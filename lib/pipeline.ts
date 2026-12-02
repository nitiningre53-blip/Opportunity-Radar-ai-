import {
  ALL_CATEGORIES,
  TRUSTED_SOURCES,
  type OpportunityCategory,
  type TrustedSource,
} from "@/config/sources";
import {
  extractOpportunitiesFromPage,
  triageSearchResults,
  understandQuery,
} from "./gemini";
import { fetchUrlsWithCache, tinyfishSearch, type FetchedPage } from "./tinyfish";
import type {
  OpportunityItem,
  RadarRequest,
  SearchResultItem,
  SourceStatusEntry,
  SSEEvent,
} from "./types";

const SOCIAL_EXCLUDE_DOMAINS = [
  "instagram.com",
  "facebook.com",
  "x.com",
  "twitter.com",
  "linkedin.com",
  "youtube.com",
  "reddit.com",
  "pinterest.com",
  "quora.com",
  "medium.com",
];

function formatDateIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function getDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function slugifyKeyword(keyword: string): string {
  return keyword
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function findSourceForUrl(url: string, sources: TrustedSource[]): TrustedSource | undefined {
  const host = getDomain(url);
  return sources.find(
    (s) =>
      url.startsWith(s.url) ||
      host === s.domain ||
      host.endsWith(`.${s.domain}`)
  );
}

function normalizeKey(title: string, org: string): string {
  return `${title}::${org}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function infoScore(item: OpportunityItem): number {
  let score = 0;
  if (item.deadline_iso) score += 3;
  if (item.stipend_or_prize) score += 2;
  if (item.eligibility) score += 1;
  if (item.evidence) score += 1;
  score += item.keyword_matches.length;
  return score;
}

export async function runRadarPipeline(
  input: RadarRequest,
  emit: (event: SSEEvent) => void
): Promise<void> {
  const today = new Date();
  const todayIso = formatDateIso(today);
  const sixtyDaysAgo = new Date(today.getTime() - 60 * 24 * 60 * 60 * 1000);
  const afterDateIso = formatDateIso(sixtyDaysAgo);

  const selectedCategories: OpportunityCategory[] =
    input.categories && input.categories.length > 0
      ? input.categories.filter((c) => ALL_CATEGORIES.includes(c))
      : [];

  // STEP 1 - UNDERSTAND
  emit({
    type: "step",
    step: "understand",
    message: "Understanding your goals and profile...",
  });
  console.log("[Radar][Step 1] Understanding input:", {
    lookingFor: input.lookingFor,
    selectedCategories,
    todayIso,
  });

  const understood = await understandQuery(
    input.lookingFor,
    input.profile,
    todayIso,
    selectedCategories
  );

  console.log("[Radar][Step 1] Extracted intent:", {
    categories: understood.categories,
    keywords: understood.keywords,
    level: understood.level,
    location_preference: understood.location_preference,
    search_queries: understood.search_queries,
  });

  emit({
    type: "keywords",
    keywords: understood.keywords,
    categories: understood.categories,
  });

  const activeSources = TRUSTED_SOURCES.filter((s) =>
    understood.categories.includes(s.category)
  );
  const activeDomains = Array.from(new Set(activeSources.map((s) => s.domain)));

  // Initialize source status map
  const sourceStatusMap = new Map<string, SourceStatusEntry>();
  for (const s of TRUSTED_SOURCES) {
    sourceStatusMap.set(s.name, {
      name: s.name,
      url: s.url,
      domain: s.domain,
      category: s.category,
      jsHeavy: s.jsHeavy,
      status: activeSources.some((a) => a.name === s.name) ? "failed" : "unused",
      chars: 0,
      opportunitiesCount: 0,
    });
  }

  // STEP 2 - GATHER (A and B in parallel)
  emit({
    type: "step",
    step: "search",
    message: `Searching ${activeSources.length} trusted sites and the web...`,
  });

  const queries = understood.search_queries.slice(0, 5);
  const bestQuery = queries[0] || input.lookingFor;

  // Prepare B: source listing URLs + up to 2 Internshala keyword-slug URLs
  const listingUrls = activeSources.map((s) => s.url);
  const internshalaActive = activeSources.some((s) => s.name === "Internshala");
  const internshalaSlugUrls: string[] = [];
  if (internshalaActive) {
    for (const kw of understood.keywords.slice(0, 2)) {
      const slug = slugifyKeyword(kw);
      if (slug) {
        internshalaSlugUrls.push(
          `https://internshala.com/internships/${slug}-internship/`
        );
      }
    }
  }

  console.log("[Radar][Step 2] Running search queries + preparing listing URLs:", {
    queries,
    bestQuery,
    activeDomains,
    listingCount: listingUrls.length,
    internshalaSlugUrls,
  });

  const searchPromise = (async () => {
    const trustedSearchPromises = queries.map((q) =>
      tinyfishSearch({
        query: q,
        location: "IN",
        language: "en",
        after_date: afterDateIso,
        include_domains: activeDomains,
      }).catch((err) => {
        console.warn(`[Radar][Step 2A] Trusted search failed for "${q}":`, err);
        return [] as SearchResultItem[];
      })
    );

    const openWebPromise = tinyfishSearch({
      query: bestQuery,
      location: "IN",
      language: "en",
      after_date: afterDateIso,
      exclude_domains: SOCIAL_EXCLUDE_DOMAINS,
    }).catch((err) => {
      console.warn(`[Radar][Step 2A] Open-web search failed:`, err);
      return [] as SearchResultItem[];
    });

    const allBatches = await Promise.all([...trustedSearchPromises, openWebPromise]);
    const merged: SearchResultItem[] = [];
    const seenUrls = new Set<string>();
    const domainCounts = new Map<string, number>();

    for (const batch of allBatches) {
      for (const item of batch) {
        if (!item?.url || seenUrls.has(item.url)) continue;
        const dom = getDomain(item.url);
        const count = domainCounts.get(dom) ?? 0;
        if (count >= 3) continue;
        seenUrls.add(item.url);
        domainCounts.set(dom, count + 1);
        merged.push(item);
      }
    }

    console.log(
      `[Radar][Step 2A] Merged ${merged.length} unique search results (max 3/domain).`
    );
    return merged;
  })();

  // Start fetching known listing pages in parallel with Search + Triage
  const preFetchUrls = Array.from(
    new Set([...listingUrls, ...internshalaSlugUrls])
  );
  for (const url of preFetchUrls) {
    const src = findSourceForUrl(url, TRUSTED_SOURCES);
    emit({
      type: "page",
      url,
      label: src?.name || getDomain(url) || url,
      status: "reading",
    });
  }

  const preFetchPromise = fetchUrlsWithCache(preFetchUrls, (page: FetchedPage) => {
    const src = findSourceForUrl(page.url, TRUSTED_SOURCES);
    console.log(
      `[Radar][Step 4] Fetched ${page.url} (${src?.name || "Web"}): status=${page.status}, chars=${page.text.length}`
    );
    emit({
      type: "page",
      url: page.url,
      label: src?.name || getDomain(page.url) || page.url,
      status: page.status,
    });
  });

  // STEP 3 - TRIAGE SEARCH RESULTS (runs as soon as search finishes)
  const searchResults = await searchPromise;
  let triaged = [];
  try {
    triaged = await triageSearchResults(
      searchResults,
      understood.keywords,
      todayIso
    );
  } catch (err) {
    console.warn("[Radar][Step 3] Gemini triage failed, falling back to top search results:", err);
    triaged = searchResults.slice(0, 8).map((r) => ({
      url: r.url,
      reason: "Fallback top search result",
    }));
  }

  console.log(
    "[Radar][Step 3] Triaged URLs:",
    triaged.map((t) => `${t.url} -> ${t.reason}`)
  );

  // STEP 4 - FETCH remaining triaged URLs + await pre-fetched listing pages
  emit({
    type: "step",
    step: "read",
    message: "Reading live opportunity pages...",
  });

  const triagedOnlyUrls = triaged
    .map((t) => t.url)
    .filter((u) => !preFetchUrls.includes(u));

  for (const url of triagedOnlyUrls) {
    const src = findSourceForUrl(url, TRUSTED_SOURCES);
    emit({
      type: "page",
      url,
      label: src?.name || getDomain(url) || url,
      status: "reading",
    });
  }

  const [preFetchedMap, triagedFetchedMap] = await Promise.all([
    preFetchPromise,
    fetchUrlsWithCache(triagedOnlyUrls, (page: FetchedPage) => {
      const src = findSourceForUrl(page.url, TRUSTED_SOURCES);
      console.log(
        `[Radar][Step 4] Fetched ${page.url} (${src?.name || "Web"}): status=${page.status}, chars=${page.text.length}`
      );
      emit({
        type: "page",
        url: page.url,
        label: src?.name || getDomain(page.url) || page.url,
        status: page.status,
      });
    }),
  ]);

  const fetchedMap = new Map<string, FetchedPage>([
    ...preFetchedMap,
    ...triagedFetchedMap,
  ]);
  const allUrlsToFetch = Array.from(
    new Set([...preFetchUrls, ...triagedOnlyUrls])
  );

  // Record source statuses from listing pages (and best status if multiple URLs hit a source)
  for (const src of activeSources) {
    const entry = sourceStatusMap.get(src.name)!;
    const page = fetchedMap.get(src.url);
    if (page) {
      entry.status = page.status;
      entry.chars = page.text.length;
    } else {
      entry.status = "failed";
    }
  }

  emit({
    type: "sources",
    sources: Array.from(sourceStatusMap.values()),
  });

  // STEP 5 - EXTRACT AND MATCH
  emit({
    type: "step",
    step: "match",
    message: "Extracting & matching opportunities to your profile...",
  });

  const pagesToExtract: Array<{ page: FetchedPage; sourceName: string }> = [];
  for (const url of allUrlsToFetch) {
    const page = fetchedMap.get(url);
    if (!page || page.status === "failed" || page.text.trim().length < 150) {
      continue;
    }
    const src = findSourceForUrl(url, TRUSTED_SOURCES);
    pagesToExtract.push({
      page,
      sourceName: src?.name || getDomain(url) || "Web",
    });
  }

  const extractedPerPage = await Promise.all(
    pagesToExtract.map(async ({ page, sourceName }) => {
      try {
        const items = await extractOpportunitiesFromPage({
          text: page.text,
          url: page.finalUrl || page.url,
          sourceName,
          todayIso,
          keywords: understood.keywords,
          profile: input.profile,
        });
        console.log(
          `[Radar][Step 5] Extracted ${items.length} items from ${sourceName} (${page.url})`
        );
        return items;
      } catch (err) {
        console.warn(`[Radar][Step 5] Extraction failed for ${page.url}:`, err);
        return [] as OpportunityItem[];
      }
    })
  );

  const allExtracted = extractedPerPage.flat();

  // STEP 6 - VALIDATE AND RANK (in code)
  let droppedExpiredCount = 0;
  const nonExpired: OpportunityItem[] = [];

  for (const item of allExtracted) {
    if (item.deadline_iso && item.deadline_iso < todayIso) {
      droppedExpiredCount++;
      continue;
    }
    nonExpired.push(item);
  }

  console.log(
    `[Radar][Step 6] Total extracted=${allExtracted.length}, droppedExpired=${droppedExpiredCount}, remaining=${nonExpired.length}`
  );

  // Dedupe by normalized title + organization (keep the one with more info)
  const dedupedMap = new Map<string, OpportunityItem>();
  for (const item of nonExpired) {
    const key = normalizeKey(item.title, item.organization);
    const existing = dedupedMap.get(key);
    if (!existing || infoScore(item) > infoScore(existing)) {
      dedupedMap.set(key, item);
    }
  }

  const ranked = Array.from(dedupedMap.values())
    .sort((a, b) => {
      if (b.fit_score !== a.fit_score) return b.fit_score - a.fit_score;
      if (a.deadline_iso && b.deadline_iso) {
        return a.deadline_iso.localeCompare(b.deadline_iso);
      }
      if (a.deadline_iso) return -1;
      if (b.deadline_iso) return 1;
      return 0;
    })
    .slice(0, 30);

  // Update per-source opportunity counts
  for (const item of ranked) {
    const entry = sourceStatusMap.get(item.source_name);
    if (entry) {
      entry.opportunitiesCount += 1;
    }
  }

  const finalSources = Array.from(sourceStatusMap.values());

  emit({
    type: "step",
    step: "done",
    message: `Found ${ranked.length} live opportunities.`,
  });

  emit({
    type: "result",
    opportunities: ranked,
    sources: finalSources,
    droppedExpiredCount,
  });
}
