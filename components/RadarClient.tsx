"use client";

import { useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Loader2,
  Radar,
  Search,
  Sparkles,
  AlertCircle,
} from "lucide-react";
import {
  ALL_CATEGORIES,
  TRUSTED_SOURCES,
  type OpportunityCategory,
} from "@/config/sources";
import type {
  OpportunityItem,
  PipelineStepId,
  SourceStatusEntry,
  SSEEvent,
} from "@/lib/types";
import { isClosingSoon, OpportunityCard } from "./OpportunityCard";

const EXAMPLES = [
  {
    label: "Paid AI/ML internship, 3rd year B.Tech",
    lookingFor: "Paid AI/ML or data science internship, remote or Bengaluru",
    profile:
      "3rd year B.Tech CSE student in India. Skills: Python, PyTorch, scikit-learn, SQL. Looking for summer/part-time paid internships.",
    categories: ["Internships"] as OpportunityCategory[],
  },
  {
    label: "Hackathons for beginners in web dev",
    lookingFor: "Beginner-friendly online or India hackathons in web development and AI",
    profile:
      "2nd year B.Tech IT student. Skills: React, Next.js, TypeScript, Tailwind CSS, Node.js. Interested in building full-stack products.",
    categories: ["Hackathons"] as OpportunityCategory[],
  },
  {
    label: "Scholarships for engineering students",
    lookingFor: "Currently open scholarships and fellowships for Indian engineering students",
    profile:
      "2nd year B.E. student in Pune. Good academic record, interested in merit-cum-means scholarships and research fellowships.",
    categories: ["Scholarships", "Fellowships"] as OpportunityCategory[],
  },
];

const PIPELINE_STEPS: Array<{ id: PipelineStepId; label: string }> = [
  { id: "understand", label: "Understanding you" },
  { id: "search", label: "Searching trusted sites" },
  { id: "read", label: "Reading pages" },
  { id: "match", label: "Matching" },
  { id: "done", label: "Done" },
];

interface PagePill {
  url: string;
  label: string;
  status: "reading" | "ok" | "thin" | "failed";
}

export function RadarClient() {
  const [lookingFor, setLookingFor] = useState("");
  const [profile, setProfile] = useState("");
  const [selectedCategories, setSelectedCategories] = useState<
    OpportunityCategory[]
  >([]);

  const [isLoading, setIsLoading] = useState(false);
  const [currentStep, setCurrentStep] = useState<PipelineStepId | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [keywords, setKeywords] = useState<string[]>([]);
  const [pagePills, setPagePills] = useState<PagePill[]>([]);
  const [opportunities, setOpportunities] = useState<OpportunityItem[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sources, setSources] = useState<SourceStatusEntry[]>(() =>
    TRUSTED_SOURCES.map((s) => ({
      ...s,
      status: "unused",
      chars: 0,
      opportunitiesCount: 0,
    }))
  );

  // Result filters
  const [filterType, setFilterType] = useState<string>("All");
  const [closingSoonOnly, setClosingSoonOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"fit" | "deadline">("fit");
  const [sourcesOpen, setSourcesOpen] = useState(false);

  const toggleCategory = (cat: OpportunityCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const applyExample = (ex: (typeof EXAMPLES)[number]) => {
    setLookingFor(ex.lookingFor);
    setProfile(ex.profile);
    setSelectedCategories(ex.categories);
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookingFor.trim() || isLoading) return;

    setIsLoading(true);
    setHasSearched(true);
    setErrorMsg(null);
    setCurrentStep("understand");
    setStatusMessage("Starting Opportunity Radar...");
    setKeywords([]);
    setPagePills([]);
    setOpportunities([]);
    setFilterType("All");
    setClosingSoonOnly(false);

    try {
      const res = await fetch("/api/radar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lookingFor: lookingFor.trim(),
          profile: profile.trim(),
          categories: selectedCategories,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error || "Couldn't reach Opportunity Radar");
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error("Stream unavailable");

      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n\n");
        buffer = lines.pop() || "";

        for (const chunk of lines) {
          const dataLine = chunk
            .split("\n")
            .find((line) => line.startsWith("data: "));
          if (!dataLine) continue;

          const event = JSON.parse(dataLine.slice(6)) as SSEEvent;
          if (event.type === "step") {
            setCurrentStep(event.step);
            setStatusMessage(event.message);
          } else if (event.type === "keywords") {
            setKeywords(event.keywords);
          } else if (event.type === "page") {
            setPagePills((prev) => {
              const idx = prev.findIndex((p) => p.url === event.url);
              if (idx === -1) {
                return [...prev, { url: event.url, label: event.label, status: event.status }];
              }
              const copy = [...prev];
              copy[idx] = { url: event.url, label: event.label, status: event.status };
              return copy;
            });
          } else if (event.type === "sources") {
            setSources(event.sources);
          } else if (event.type === "result") {
            setOpportunities(event.opportunities);
            setSources(event.sources);
            setCurrentStep("done");
          } else if (event.type === "error") {
            setErrorMsg(event.message);
            setCurrentStep(null);
          }
        }
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Something went wrong. Please try again."
      );
      setCurrentStep(null);
    } finally {
      setIsLoading(false);
    }
  };

  const filteredOpportunities = useMemo(() => {
    let list = [...opportunities];
    if (filterType !== "All") {
      list = list.filter((item) => item.type === filterType);
    }
    if (closingSoonOnly) {
      list = list.filter((item) => isClosingSoon(item.deadline_iso));
    }
    list.sort((a, b) => {
      if (sortBy === "deadline") {
        if (a.deadline_iso && b.deadline_iso) {
          return a.deadline_iso.localeCompare(b.deadline_iso);
        }
        if (a.deadline_iso) return -1;
        if (b.deadline_iso) return 1;
        return b.fit_score - a.fit_score;
      }
      if (b.fit_score !== a.fit_score) return b.fit_score - a.fit_score;
      if (a.deadline_iso && b.deadline_iso) {
        return a.deadline_iso.localeCompare(b.deadline_iso);
      }
      return a.deadline_iso ? -1 : b.deadline_iso ? 1 : 0;
    });
    return list;
  }, [opportunities, filterType, closingSoonOnly, sortBy]);

  const currentStepIdx = currentStep
    ? PIPELINE_STEPS.findIndex((s) => s.id === currentStep)
    : -1;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Hero */}
      <header className="text-center">
        <div className="mx-auto inline-flex items-center gap-2 rounded-full border border-indigo-200 bg-indigo-50 px-3.5 py-1 text-xs font-semibold text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
          <Radar className="h-3.5 w-3.5" />
          Live Web Intelligence for Indian Students
        </div>
        <h1 className="mt-4 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
          Opportunity Radar
        </h1>
        <p className="mt-2 text-base text-slate-600 dark:text-slate-400">
          Live opportunities from 20 trusted sources, matched to you
        </p>
      </header>

      {/* Search Form */}
      <form
        onSubmit={handleSearch}
        className="mt-8 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="grid gap-5 md:grid-cols-2">
          <div>
            <label
              htmlFor="lookingFor"
              className="block text-sm font-semibold text-slate-800 dark:text-slate-200"
            >
              What are you looking for?
            </label>
            <textarea
              id="lookingFor"
              rows={3}
              required
              value={lookingFor}
              onChange={(e) => setLookingFor(e.target.value)}
              placeholder='e.g. "paid ML internship, remote, or AI hackathons"'
              className="mt-1.5 w-full rounded-xl border border-slate-300 bg-slate-50/50 px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder-slate-500 dark:focus:bg-slate-950"
            />
          </div>

          <div>
            <label
              htmlFor="profile"
              className="block text-sm font-semibold text-slate-800 dark:text-slate-200"
            >
              About you
            </label>
            <textarea
              id="profile"
              rows={3}
              value={profile}
              onChange={(e) => setProfile(e.target.value)}
              placeholder="Course, year, college/city, skills, interests (e.g. 3rd year B.Tech CSE, Bengaluru, Python & React)"
              className="mt-1.5 w-full rounded-xl border border-slate-300 bg-slate-50/50 px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder-slate-500 dark:focus:bg-slate-950"
            />
          </div>
        </div>

        {/* Category Chips */}
        <div className="mt-4">
          <span className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Categories
          </span>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setSelectedCategories([])}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                selectedCategories.length === 0
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              All
            </button>
            {ALL_CATEGORIES.map((cat) => {
              const active = selectedCategories.includes(cat);
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => toggleCategory(cat)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                    active
                      ? "bg-indigo-600 text-white shadow-sm"
                      : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        </div>

        {/* Example Buttons + Submit */}
        <div className="mt-5 flex flex-col gap-4 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400">
              <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
              Try:
            </span>
            {EXAMPLES.map((ex) => (
              <button
                key={ex.label}
                type="button"
                onClick={() => applyExample(ex)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50/60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-indigo-700"
              >
                {ex.label}
              </button>
            ))}
          </div>

          <button
            type="submit"
            disabled={isLoading || !lookingFor.trim()}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-indigo-500 dark:hover:bg-indigo-600"
          >
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Scanning live sites...
              </>
            ) : (
              <>
                <Search className="h-4 w-4" />
                Find opportunities
              </>
            )}
          </button>
        </div>
      </form>

      {/* Error Banner */}
      {errorMsg && (
        <div className="mt-6 flex items-center gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Live Progress Tracker */}
      {(isLoading || currentStep) && (
        <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 sm:gap-4">
              {PIPELINE_STEPS.map((step, idx) => {
                const isDone =
                  currentStep === "done" || idx < currentStepIdx;
                const isActive =
                  isLoading && idx === currentStepIdx && currentStep !== "done";
                return (
                  <div key={step.id} className="flex items-center gap-1.5 text-xs sm:text-sm">
                    <span
                      className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold ${
                        isDone
                          ? "bg-emerald-500 text-white"
                          : isActive
                            ? "bg-indigo-600 text-white"
                            : "bg-slate-200 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {isDone ? (
                        <Check className="h-3 w-3" />
                      ) : isActive ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        idx + 1
                      )}
                    </span>
                    <span
                      className={
                        isDone || isActive
                          ? "font-medium text-slate-900 dark:text-slate-100"
                          : "text-slate-400 dark:text-slate-500"
                      }
                    >
                      {step.label}
                    </span>
                    {idx < PIPELINE_STEPS.length - 1 && (
                      <span className="ml-1 text-slate-300 dark:text-slate-700">
                        →
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
            {statusMessage && (
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {statusMessage}
              </span>
            )}
          </div>

          {keywords.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs font-medium text-slate-500 dark:text-slate-400">
                Understood keywords:
              </span>
              {keywords.map((kw) => (
                <span
                  key={kw}
                  className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                >
                  {kw}
                </span>
              ))}
            </div>
          )}

          {pagePills.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {pagePills.map((p) => {
                const dot =
                  p.status === "ok"
                    ? "bg-emerald-500"
                    : p.status === "thin"
                      ? "bg-amber-500"
                      : p.status === "failed"
                        ? "bg-red-500"
                        : "bg-indigo-500 animate-pulse";
                return (
                  <a
                    key={p.url}
                    href={p.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={p.url}
                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] text-slate-600 transition hover:border-indigo-300 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-indigo-600 dark:hover:text-indigo-300"
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
                    {p.label}
                  </a>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Results */}
      {hasSearched && !isLoading && !errorMsg && (
        <section className="mt-8">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              {["All", ...ALL_CATEGORIES].map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setFilterType(type)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    filterType === type
                      ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                      : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  {type}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setClosingSoonOnly((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition ${
                  closingSoonOnly
                    ? "bg-red-600 text-white"
                    : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                }`}
              >
                <Clock className="h-3.5 w-3.5" />
                Closing soon
              </button>

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as "fit" | "deadline")}
                aria-label="Sort opportunities"
                className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                <option value="fit">Sort: Best match</option>
                <option value="deadline">Sort: Deadline</option>
              </select>
            </div>
          </div>

          {filteredOpportunities.length > 0 ? (
            <div className="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {filteredOpportunities.map((item, idx) => (
                <OpportunityCard key={`${item.link}-${idx}`} item={item} />
              ))}
            </div>
          ) : (
            <div className="mt-6 rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
              <p className="text-base font-medium text-slate-800 dark:text-slate-200">
                No currently open opportunities matched these filters.
              </p>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Expired items are automatically hidden. Try selecting “All” categories or broadening your search terms.
              </p>
            </div>
          )}
        </section>
      )}

      {/* Collapsible Sources Panel */}
      <section className="mt-10 rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setSourcesOpen((o) => !o)}
          className="flex w-full items-center justify-between px-5 py-4 text-left"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Sources ({sources.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Live fetch health and opportunities found per trusted source
            </p>
          </div>
          {sourcesOpen ? (
            <ChevronUp className="h-4 w-4 text-slate-500" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-500" />
          )}
        </button>

        {sourcesOpen && (
          <div className="border-t border-slate-100 px-5 py-4 dark:border-slate-800">
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {sources.map((src) => {
                const dotColor =
                  src.status === "ok"
                    ? "bg-emerald-500"
                    : src.status === "thin"
                      ? "bg-amber-500"
                      : src.status === "failed"
                        ? "bg-red-500"
                        : "bg-slate-300 dark:bg-slate-600";
                return (
                  <div
                    key={src.name}
                    className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-950/60"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${dotColor}`}
                        title={src.status}
                      />
                      <a
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="truncate font-medium text-slate-700 hover:underline dark:text-slate-200"
                      >
                        {src.name}
                      </a>
                    </div>
                    <span className="ml-2 shrink-0 text-slate-500 dark:text-slate-400">
                      {src.opportunitiesCount} found
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
