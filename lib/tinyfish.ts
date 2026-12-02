import { chunkArray, createLimiter, sleep } from "./concurrency";
import type { SearchResultItem } from "./types";

const SEARCH_ENDPOINT = "https://api.search.tinyfish.ai";
const FETCH_ENDPOINT = "https://api.fetch.tinyfish.ai";
const SEARCH_TIMEOUT_MS = 15_000;
const FETCH_TIMEOUT_MS = 150_000;
const CACHE_TTL_MS = 30 * 60 * 1000;

const tinyfishLimiter = createLimiter(4);
let loggedFirstSearchResponse = false;

export interface FetchedPage {
  url: string;
  finalUrl: string;
  title: string;
  text: string;
  status: "ok" | "thin" | "failed";
}

const pageCache = new Map<string, { page: FetchedPage; expiresAt: number }>();

export class TinyFishError extends Error {
  status?: number;
  friendlyMessage: string;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "TinyFishError";
    this.status = status;
    this.friendlyMessage = mapTinyFishError(status);
  }
}

export function mapTinyFishError(status?: number): string {
  if (status === 401 || status === 403) return "Your API key looks wrong";
  if (status === 429) return "Too many requests, wait a minute";
  if (status === 402) return "Daily free limit reached";
  return "Couldn't reach TinyFish";
}

function getApiKey(): string {
  const key = process.env.TINYFISH_API_KEY?.trim();
  if (!key) {
    throw new TinyFishError("Missing TINYFISH_API_KEY", 401);
  }
  return key;
}

async function requestWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const attempt = async (): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      throw new TinyFishError(
        err instanceof Error ? err.message : "Network error"
      );
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await attempt();
  if (res.status === 429) {
    console.warn("[TinyFish] Hit 429 rate limit, retrying once after 3s...");
    await sleep(3000);
    res = await attempt();
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new TinyFishError(
      `TinyFish HTTP ${res.status}: ${body.slice(0, 200)}`,
      res.status
    );
  }

  return res;
}

export interface SearchParams {
  query: string;
  location?: string;
  language?: string;
  after_date?: string;
  include_domains?: string[];
  exclude_domains?: string[];
}

export async function tinyfishSearch(
  params: SearchParams
): Promise<SearchResultItem[]> {
  return tinyfishLimiter(async () => {
    const apiKey = getApiKey();
    const url = new URL(SEARCH_ENDPOINT);
    url.searchParams.set("query", params.query);
    url.searchParams.set("location", params.location ?? "IN");
    url.searchParams.set("language", params.language ?? "en");
    if (params.after_date) {
      url.searchParams.set("after_date", params.after_date);
    }
    if (params.include_domains && params.include_domains.length > 0) {
      url.searchParams.set("include_domains", params.include_domains.join(","));
    }
    if (params.exclude_domains && params.exclude_domains.length > 0) {
      url.searchParams.set("exclude_domains", params.exclude_domains.join(","));
    }

    const res = await requestWithRetry(
      url.toString(),
      {
        method: "GET",
        headers: {
          "X-API-Key": apiKey,
        },
      },
      SEARCH_TIMEOUT_MS
    );

    const data = await res.json();
    if (!loggedFirstSearchResponse) {
      loggedFirstSearchResponse = true;
      console.log(
        "[TinyFish Search] Raw first response:",
        JSON.stringify(data).slice(0, 1500)
      );
    }

    return Array.isArray(data?.results) ? data.results : [];
  });
}

interface RawFetchResult {
  url: string;
  final_url?: string;
  title?: string | null;
  text?: string | null;
}

interface RawFetchError {
  url: string;
  error?: string;
  message?: string;
}

export async function tinyfishFetchBatch(urls: string[]): Promise<{
  results: RawFetchResult[];
  errors: RawFetchError[];
}> {
  if (urls.length === 0) return { results: [], errors: [] };

  return tinyfishLimiter(async () => {
    const apiKey = getApiKey();
    const res = await requestWithRetry(
      FETCH_ENDPOINT,
      {
        method: "POST",
        headers: {
          "X-API-Key": apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ urls: urls.slice(0, 10) }),
      },
      FETCH_TIMEOUT_MS
    );

    const data = await res.json();
    return {
      results: Array.isArray(data?.results) ? data.results : [],
      errors: Array.isArray(data?.errors) ? data.errors : [],
    };
  });
}

export async function fetchUrlsWithCache(
  urls: string[],
  onPageDone?: (page: FetchedPage) => void
): Promise<Map<string, FetchedPage>> {
  const uniqueUrls = Array.from(new Set(urls));
  const resultMap = new Map<string, FetchedPage>();
  const uncached: string[] = [];
  const now = Date.now();

  for (const url of uniqueUrls) {
    const cached = pageCache.get(url);
    if (cached && cached.expiresAt > now) {
      resultMap.set(url, cached.page);
      onPageDone?.(cached.page);
    } else {
      if (cached) pageCache.delete(url);
      uncached.push(url);
    }
  }

  if (uncached.length === 0) {
    return resultMap;
  }

  const batches = chunkArray(uncached, 10);
  await Promise.all(
    batches.map(async (batch) => {
      try {
        const { results, errors } = await tinyfishFetchBatch(batch);
        const seenInBatch = new Set<string>();

        for (const item of results) {
          const text = typeof item.text === "string" ? item.text : "";
          const status: FetchedPage["status"] =
            text.trim().length >= 500 ? "ok" : "thin";
          const page: FetchedPage = {
            url: item.url,
            finalUrl: item.final_url || item.url,
            title: item.title || item.url,
            text,
            status,
          };
          seenInBatch.add(item.url);
          resultMap.set(item.url, page);
          pageCache.set(item.url, { page, expiresAt: Date.now() + CACHE_TTL_MS });
          onPageDone?.(page);
        }

        for (const err of errors) {
          const failedPage: FetchedPage = {
            url: err.url,
            finalUrl: err.url,
            title: err.url,
            text: "",
            status: "failed",
          };
          seenInBatch.add(err.url);
          resultMap.set(err.url, failedPage);
          onPageDone?.(failedPage);
        }

        for (const reqUrl of batch) {
          if (!seenInBatch.has(reqUrl)) {
            const failedPage: FetchedPage = {
              url: reqUrl,
              finalUrl: reqUrl,
              title: reqUrl,
              text: "",
              status: "failed",
            };
            resultMap.set(reqUrl, failedPage);
            onPageDone?.(failedPage);
          }
        }
      } catch (err) {
        if (
          err instanceof TinyFishError &&
          (err.status === 401 || err.status === 402 || err.status === 403 || err.status === 429)
        ) {
          throw err;
        }
        console.error("[TinyFish Fetch] Batch failed:", err);
        for (const reqUrl of batch) {
          const failedPage: FetchedPage = {
            url: reqUrl,
            finalUrl: reqUrl,
            title: reqUrl,
            text: "",
            status: "failed",
          };
          resultMap.set(reqUrl, failedPage);
          onPageDone?.(failedPage);
        }
      }
    })
  );

  return resultMap;
}
