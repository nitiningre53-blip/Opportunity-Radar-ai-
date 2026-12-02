import type { OpportunityCategory } from "@/config/sources";

export interface RadarRequest {
  lookingFor: string;
  profile: string;
  categories?: OpportunityCategory[];
}

export interface UnderstandResult {
  categories: OpportunityCategory[];
  keywords: string[];
  skills: string[];
  level: "1st year" | "2nd year" | "3rd year" | "final year" | "graduate";
  location_preference: string;
  search_queries: string[];
}

export interface SearchResultItem {
  position?: number;
  title: string;
  snippet: string;
  url: string;
  site_name?: string;
  date?: string;
}

export interface TriagedUrl {
  url: string;
  reason: string;
}

export type SourceHealthStatus = "ok" | "thin" | "failed" | "unused";

export interface SourceStatusEntry {
  name: string;
  url: string;
  domain: string;
  category: OpportunityCategory;
  jsHeavy: boolean;
  status: SourceHealthStatus;
  chars: number;
  opportunitiesCount: number;
}

export type OpportunityType =
  | "Internship"
  | "Hackathon"
  | "Competition"
  | "Scholarship"
  | "Fellowship"
  | "Open Source";

export type OpportunityMode =
  | "Online"
  | "In-person"
  | "Hybrid"
  | "Remote"
  | "Unknown";

export interface OpportunityItem {
  title: string;
  organization: string;
  type: OpportunityType;
  mode: OpportunityMode;
  location: string;
  deadline_text: string;
  deadline_iso: string | null;
  eligibility: string;
  stipend_or_prize: string | null;
  link: string;
  evidence: string;
  keyword_matches: string[];
  fit_score: number;
  why_it_fits: string;
  source_name: string;
}

export type PipelineStepId =
  | "understand"
  | "search"
  | "read"
  | "match"
  | "done";

export type SSEEvent =
  | { type: "step"; step: PipelineStepId; message: string }
  | { type: "keywords"; keywords: string[]; categories: OpportunityCategory[] }
  | { type: "page"; url: string; label: string; status: "reading" | "ok" | "thin" | "failed" }
  | { type: "sources"; sources: SourceStatusEntry[] }
  | { type: "result"; opportunities: OpportunityItem[]; sources: SourceStatusEntry[]; droppedExpiredCount: number }
  | { type: "error"; message: string };
