"use client";

import { Calendar, ExternalLink, MapPin, Award, CheckCircle2 } from "lucide-react";
import type { OpportunityItem, OpportunityType } from "@/lib/types";

const TYPE_BADGE_CLASSES: Record<OpportunityType, string> = {
  Internship:
    "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800",
  Hackathon:
    "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/60 dark:text-purple-300 dark:border-purple-800",
  Competition:
    "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800",
  Scholarship:
    "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800",
  Fellowship:
    "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800",
  "Open Source":
    "bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:border-teal-800",
};

export function isClosingSoon(deadlineIso: string | null): boolean {
  if (!deadlineIso) return false;
  const now = new Date();
  const todayMidnight = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  const target = new Date(`${deadlineIso}T00:00:00Z`);
  const diffDays = (target.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24);
  return diffDays >= 0 && diffDays <= 7;
}

export function OpportunityCard({ item }: { item: OpportunityItem }) {
  const closingSoon = isClosingSoon(item.deadline_iso);

  const scoreColor =
    item.fit_score >= 8
      ? "bg-emerald-100 text-emerald-800 ring-emerald-500/30 dark:bg-emerald-950 dark:text-emerald-300"
      : item.fit_score >= 5
        ? "bg-amber-100 text-amber-800 ring-amber-500/30 dark:bg-amber-950 dark:text-amber-300"
        : "bg-slate-100 text-slate-600 ring-slate-400/30 dark:bg-slate-800 dark:text-slate-300";

  const badgeClass =
    TYPE_BADGE_CLASSES[item.type] ||
    "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700";

  return (
    <article className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:shadow-md dark:border-slate-800 dark:bg-slate-900">
      <div>
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${badgeClass}`}
            >
              {item.type}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              via {item.source_name}
            </span>
          </div>

          <div
            title={`Fit score: ${item.fit_score}/10`}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold ring-1 ${scoreColor}`}
          >
            {item.fit_score}
          </div>
        </div>

        <h3 className="mt-3 text-base font-semibold leading-snug text-slate-900 dark:text-slate-100">
          {item.title}
        </h3>
        <p className="mt-0.5 text-sm font-medium text-slate-600 dark:text-slate-300">
          {item.organization}
        </p>

        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-slate-600 dark:text-slate-400">
          <span className="inline-flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5 text-slate-400" />
            {item.mode}
            {item.location ? ` · ${item.location}` : ""}
          </span>

          {item.deadline_iso ? (
            <span
              className={`inline-flex items-center gap-1 font-medium ${
                closingSoon
                  ? "text-red-600 dark:text-red-400"
                  : "text-slate-700 dark:text-slate-300"
              }`}
            >
              <Calendar className="h-3.5 w-3.5" />
              {item.deadline_text || item.deadline_iso}
              {closingSoon ? " (Closing soon)" : ""}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-slate-400 dark:text-slate-500">
              <Calendar className="h-3.5 w-3.5" />
              Deadline not listed - check link
            </span>
          )}
        </div>

        {item.stipend_or_prize && (
          <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-indigo-50/70 px-2.5 py-1 text-xs font-medium text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300">
            <Award className="h-3.5 w-3.5" />
            {item.stipend_or_prize}
          </div>
        )}

        {item.eligibility && (
          <p className="mt-2.5 flex items-start gap-1.5 text-xs text-slate-600 dark:text-slate-400">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
            <span>{item.eligibility}</span>
          </p>
        )}

        <p className="mt-3 text-sm italic text-slate-700 dark:text-slate-300">
          “{item.why_it_fits}”
        </p>

        {item.keyword_matches.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {item.keyword_matches.map((kw) => (
              <span
                key={kw}
                className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
              >
                {kw}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800">
        <a
          href={item.link}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-600"
        >
          Apply / View
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>
    </article>
  );
}
