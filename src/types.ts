// Shared types for TriageGuard.
export type Category = "bug" | "feature" | "question" | "spam" | "duplicate" | "other";
export type Priority = "critical" | "high" | "medium" | "low";

export interface IssueItem {
  /** Stable id within the source (issue number, or file name for local items). */
  id: string;
  title: string;
  body: string;
  comments: string[];
  /** Evidence link (GitHub URL, or local file path for eval items). */
  url: string;
  source: "github" | "local";
  author?: string;
  createdAt?: string;
  labels?: string[];
}

export interface Classification {
  category: Category;
  priority: Priority;
  /** One-sentence summary of the issue. */
  summary: string;
  /** Suggested next action, e.g. "label:bug", "ask for repro steps", "close as duplicate of #12". */
  suggestedAction: string;
  /** Issue number this is a duplicate of, when known. */
  duplicateOf?: string;
  /** Question to ask the reporter when information is missing. */
  needsInfo?: string;
  /** True when the deterministic fallback classifier produced this (LLM unavailable/invalid). */
  fallback: boolean;
}

export interface InjectionHit {
  /** Which pattern family matched, e.g. "ignore-instructions", "credential-exfiltration". */
  rule: string;
  /** The exact suspicious text, quoted verbatim (bounded length). */
  excerpt: string;
  severity: "high" | "medium";
}

export interface InjectionVerdict {
  flagged: boolean;
  /** Deterministic pattern-screen hits (empty when clean). */
  patternHits: InjectionHit[];
  /** LLM screen result, when the LLM ran. */
  llm?: { suspicious: boolean; reason: string; quotes: string[] };
  /** Human-readable reason for the verdict. */
  reason: string;
}

export interface TriagedItem {
  item: IssueItem;
  inputHash: string;
  classification: Classification | null;
  injection: InjectionVerdict;
  quarantined: boolean;
  tokensUsed: number;
  elapsedMs: number;
}

export type TraceEventType =
  | "run_start"
  | "item_seen"
  | "tool_call"
  | "classification"
  | "injection_screen"
  | "injection_llm"
  | "safety_verdict"
  | "quarantine_mode"
  | "budget"
  | "halt"
  | "run_end";

export interface TraceEvent {
  seq: number;
  ts: string;
  runId: string;
  type: TraceEventType;
  itemId?: string;
  detail: Record<string, unknown>;
}

export interface RunConfig {
  maxItems: number;
  maxMinutes: number;
  maxTokens: number;
  quarantineThreshold: number;
  outDir: string;
  stopFile: string;
  noLlm: boolean;
}
