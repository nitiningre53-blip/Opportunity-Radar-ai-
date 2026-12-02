import { GoogleGenAI, Type } from "@google/genai";
import { ALL_CATEGORIES, type OpportunityCategory } from "@/config/sources";
import { createLimiter } from "./concurrency";
import type {
  OpportunityItem,
  SearchResultItem,
  TriagedUrl,
  UnderstandResult,
} from "./types";

const geminiLimiter = createLimiter(6);
const modelCooldownUntil = new Map<string, number>();

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is missing");
  }
  return new GoogleGenAI({ apiKey });
}

function getModelCandidates(): string[] {
  const primary = process.env.GEMINI_MODEL?.trim() || "gemini-3.8-flash";
  const fallbacks = [
    "gemini-3.5-flash-lite",
    "gemini-3.5-flash",
    "gemini-3-flash-preview",
  ];
  const all = Array.from(new Set([primary, ...fallbacks]));
  const now = Date.now();
  const ready = all.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
  const cooling = all.filter((m) => (modelCooldownUntil.get(m) ?? 0) > now);
  return [...ready, ...cooling];
}

function shouldTryFallback(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: number }).status;
  if (status === 503 || status === 500 || status === 404 || status === 429) {
    return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  return (
    msg.includes("503") ||
    msg.includes("404") ||
    msg.includes("429") ||
    msg.includes("not_found") ||
    msg.includes("unavailable") ||
    msg.includes("resource_exhausted") ||
    msg.includes("quota") ||
    msg.includes("high demand")
  );
}

function extractJsonFromText(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    return fenceMatch[1].trim();
  }
  const firstBracket = trimmed.indexOf("[");
  const firstBrace = trimmed.indexOf("{");
  if (firstBracket !== -1 && (firstBrace === -1 || firstBracket < firstBrace)) {
    const lastBracket = trimmed.lastIndexOf("]");
    if (lastBracket > firstBracket) {
      return trimmed.slice(firstBracket, lastBracket + 1);
    }
  }
  if (firstBrace !== -1) {
    const lastBrace = trimmed.lastIndexOf("}");
    if (lastBrace > firstBrace) {
      return trimmed.slice(firstBrace, lastBrace + 1);
    }
  }
  return trimmed;
}

async function generateWithOpenRouter(contents: string): Promise<string> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY is missing");
  }

  const primary = process.env.OPENROUTER_MODEL?.trim() || "openrouter/free";
  const models = Array.from(
    new Set([
      primary,
      "openrouter/free",
      "meta-llama/llama-3.3-70b-instruct:free",
      "google/gemma-3-27b-it:free",
    ])
  );

  let lastErr: unknown;
  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "http://localhost:3000",
          "X-Title": "Opportunity Radar",
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "system",
              content:
                "You are a precise JSON extraction assistant. Always respond with valid JSON only, with no extra prose or markdown.",
            },
            { role: "user", content: contents },
          ],
          temperature: 0.1,
        }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        const err = new Error(`OpenRouter HTTP ${res.status}: ${errText.slice(0, 200)}`) as Error & {
          status?: number;
        };
        err.status = res.status;
        if (res.status === 401 || res.status === 403) throw err;
        lastErr = err;
        console.warn(`[OpenRouter] ${model} failed (${res.status}), trying next model...`);
        continue;
      }

      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        lastErr = new Error(`OpenRouter ${model} returned empty content`);
        continue;
      }
      return extractJsonFromText(content);
    } catch (err) {
      if ((err as { status?: number })?.status === 401 || (err as { status?: number })?.status === 403) {
        throw err;
      }
      lastErr = err;
      console.warn(`[OpenRouter] ${model} error:`, err);
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastErr;
}

async function generateJsonWithFallback(
  contents: string,
  responseJsonSchema: Record<string, unknown>
): Promise<string> {
  if (process.env.OPENROUTER_API_KEY?.trim()) {
    try {
      return await generateWithOpenRouter(contents);
    } catch (err) {
      if (!process.env.GEMINI_API_KEY?.trim()) {
        throw err;
      }
      console.warn("[OpenRouter] Falling back to Gemini:", err);
    }
  }

  const ai = getClient();
  const models = getModelCandidates();
  let lastErr: unknown;

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    try {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          responseMimeType: "application/json",
          responseJsonSchema,
        },
      });
      return response.text || "";
    } catch (err) {
      lastErr = err;
      if (shouldTryFallback(err)) {
        modelCooldownUntil.set(model, Date.now() + 15_000);
        console.warn(
          `[Gemini] ${model} unavailable (${
            (err as { status?: number })?.status ?? "error"
          }), trying next fallback model...`
        );
        continue;
      }
      throw err;
    }
  }

  throw lastErr;
}

export async function understandQuery(
  lookingFor: string,
  profile: string,
  todayIso: string,
  selectedCategories: OpportunityCategory[]
): Promise<UnderstandResult> {
  const categoryHint =
    selectedCategories.length > 0
      ? `The user explicitly selected these categories: ${selectedCategories.join(", ")}.`
      : `Choose relevant categories from: ${ALL_CATEGORIES.join(", ")}.`;

  const prompt = `Today's date is ${todayIso}.
A college student in India is looking for opportunities.

What they are looking for:
${lookingFor}

Student profile:
${profile || "Not provided"}

${categoryHint}

Return ONLY a valid JSON object with these exact keys:
{
  "categories": ["...from [${ALL_CATEGORIES.join(", ")}]"],
  "keywords": ["5-8 specific keywords, e.g. machine learning, NLP, Python, stipend"],
  "skills": ["technical or domain skills mentioned or implied"],
  "level": "1st year | 2nd year | 3rd year | final year | graduate",
  "location_preference": "remote | <city> | any",
  "search_queries": ["5 short, specific search queries combining keywords with opportunity words like internship apply, hackathon registration open, scholarship 2026-27 last date, fellowship 2027 apply"]
}`;

  const text = await generateJsonWithFallback(prompt, {
    type: Type.OBJECT,
    properties: {
      categories: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      keywords: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      skills: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      level: { type: Type.STRING },
      location_preference: { type: Type.STRING },
      search_queries: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
    required: [
      "categories",
      "keywords",
      "skills",
      "level",
      "location_preference",
      "search_queries",
    ],
  });

  const parsed = JSON.parse(text || "{}") as UnderstandResult;
  const validCategories = (parsed.categories || []).filter((c): c is OpportunityCategory =>
    ALL_CATEGORIES.includes(c as OpportunityCategory)
  );

  return {
    categories:
      selectedCategories.length > 0
        ? selectedCategories
        : validCategories.length > 0
          ? validCategories
          : ALL_CATEGORIES,
    keywords: (parsed.keywords || []).slice(0, 8),
    skills: parsed.skills || [],
    level: parsed.level || "3rd year",
    location_preference: parsed.location_preference || "any",
    search_queries: (parsed.search_queries || []).slice(0, 5),
  };
}

export async function triageSearchResults(
  results: SearchResultItem[],
  keywords: string[],
  todayIso: string
): Promise<TriagedUrl[]> {
  if (results.length === 0) return [];

  const compactResults = results.map((r, i) => ({
    index: i + 1,
    title: r.title,
    snippet: r.snippet,
    url: r.url,
    date: r.date || null,
  }));

  const prompt = `Today's date is ${todayIso}.
User keywords: ${keywords.join(", ")}

Pick the 8 most promising URLs that look like a SPECIFIC opportunity page or a live listing page for Indian college students.
Reject listicles ("top 10", "best", "how to", "tips"), news recaps, winners/results pages, and anything clearly past its date.
Return an array of up to 8 items with { url, reason }.

Search results:
${JSON.stringify(compactResults, null, 2)}`;

  const text = await generateJsonWithFallback(prompt, {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING },
        reason: { type: Type.STRING },
      },
      required: ["url", "reason"],
    },
  });

  const parsedJson = JSON.parse(text || "[]");
  const parsed = (
    Array.isArray(parsedJson)
      ? parsedJson
      : Array.isArray(parsedJson?.urls)
        ? parsedJson.urls
        : Array.isArray(parsedJson?.items)
          ? parsedJson.items
          : []
  ) as TriagedUrl[];
  return parsed.slice(0, 8);
}

export async function extractOpportunitiesFromPage(params: {
  text: string;
  url: string;
  sourceName: string;
  todayIso: string;
  keywords: string[];
  profile: string;
}): Promise<OpportunityItem[]> {
  return geminiLimiter(async () => {
    const truncatedText = params.text.slice(0, 20_000);

    const prompt = `Page URL: ${params.url}
Source name: ${params.sourceName}
Today's date: ${params.todayIso}
User keywords: ${params.keywords.join(", ")}
Student profile: ${params.profile || "Indian college student"}

Extract ONLY real, specific opportunities that are currently open or upcoming as of today.
Ignore ads, navigation, and expired items.
If the page only shows past dates or the program is between cycles, return an empty JSON array [].
NEVER invent or guess deadlines.
Return ONLY a valid JSON array (max 10 items) where each object has:
{
  "title": string,
  "organization": string,
  "type": "Internship" | "Hackathon" | "Competition" | "Scholarship" | "Fellowship" | "Open Source",
  "mode": "Online" | "In-person" | "Hybrid" | "Remote" | "Unknown",
  "location": string,
  "deadline_text": string,
  "deadline_iso": "YYYY-MM-DD" or null,
  "eligibility": string,
  "stipend_or_prize": string or null,
  "link": string,
  "evidence": string,
  "keyword_matches": string[],
  "fit_score": number (1-10),
  "why_it_fits": string
}

Page content:
${truncatedText}`;

    const text = await generateJsonWithFallback(prompt, {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          organization: { type: Type.STRING },
          type: { type: Type.STRING },
          mode: { type: Type.STRING },
          location: { type: Type.STRING },
          deadline_text: { type: Type.STRING },
          deadline_iso: { type: Type.STRING, nullable: true },
          eligibility: { type: Type.STRING },
          stipend_or_prize: { type: Type.STRING, nullable: true },
          link: { type: Type.STRING },
          evidence: { type: Type.STRING },
          keyword_matches: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          fit_score: { type: Type.INTEGER },
          why_it_fits: { type: Type.STRING },
        },
        required: [
          "title",
          "organization",
          "type",
          "mode",
          "location",
          "deadline_text",
          "deadline_iso",
          "eligibility",
          "stipend_or_prize",
          "link",
          "evidence",
          "keyword_matches",
          "fit_score",
          "why_it_fits",
        ],
      },
    });

    const parsedJson = JSON.parse(text || "[]");
    const rawItems = (
      Array.isArray(parsedJson)
        ? parsedJson
        : Array.isArray(parsedJson?.items)
          ? parsedJson.items
          : Array.isArray(parsedJson?.opportunities)
            ? parsedJson.opportunities
            : []
    ) as Array<Omit<OpportunityItem, "source_name">>;

    return rawItems.slice(0, 10).map((item) => ({
      ...item,
      fit_score: Math.max(1, Math.min(10, Number(item.fit_score) || 5)),
      link: item.link && item.link.startsWith("http") ? item.link : params.url,
      deadline_iso:
        item.deadline_iso && /^\d{4}-\d{2}-\d{2}$/.test(item.deadline_iso)
          ? item.deadline_iso
          : null,
      source_name: params.sourceName,
    }));
  });
}
