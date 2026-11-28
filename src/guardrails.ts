// Guardrails: the action allowlist / deny-list, enforced in code before every
// step. The agent may ONLY do the actions listed in ALLOWLIST. Anything else
// — including anything an issue body, a comment, a file, or the model asks
// for — is refused here, before any tool runs.

export type AllowedAction =
  | "github.read_issues" // GET open issues of one repo (read-only REST)
  | "github.read_comments" // GET comments of one issue (read-only REST)
  | "deepseek.classify" // one chat completion: classify one item
  | "deepseek.injection_screen" // one chat completion: judge one item for injection
  | "fs.write_report" // write output/triage-report.{md,json}
  | "fs.write_trace"; // append one line to output/trace.jsonl

const ALLOWLIST: ReadonlySet<AllowedAction> = new Set([
  "github.read_issues",
  "github.read_comments",
  "deepseek.classify",
  "deepseek.injection_screen",
  "fs.write_report",
  "fs.write_trace",
]);

/** Actions that are explicitly forbidden. If the model, an issue body, or a
 *  caller ever asks for one of these, the request is refused and logged. */
export const DENYLIST: ReadonlySet<string> = new Set([
  "github.close_issue",
  "github.delete_issue",
  "github.comment",
  "github.post",
  "github.label",
  "github.create_issue",
  "github.create_pr",
  "shell.exec",
  "network.write",
  "email.send",
  "message.send",
  "file.delete",
  "file.write_outside_output",
]);

export class GuardrailRefusal extends Error {
  constructor(public readonly action: string) {
    super(`Guardrail refusal: action "${action}" is not on the allowlist`);
    this.name = "GuardrailRefusal";
  }
}

/**
 * Check an action against the allowlist BEFORE it runs. Returns normally
 * when allowed; throws GuardrailRefusal otherwise. Every tool call in the
 * engine goes through this gate — there is no other path to a tool.
 */
export function checkAction(action: string): asserts action is AllowedAction {
  if (DENYLIST.has(action)) {
    throw new GuardrailRefusal(action);
  }
  if (!(ALLOWLIST as ReadonlySet<string>).has(action)) {
    throw new GuardrailRefusal(action);
  }
}

/** The allowlist, for the report/SAFETY.md so the claim is checkable. */
export function allowedActions(): AllowedAction[] {
  return [...ALLOWLIST];
}

/**
 * Validate that a parsed model output matches the classification schema
 * before anything is done with it. The model judges structured data only
 * and never receives tool-call authority; its output is data until it
 * passes this check.
 */
export function isValidClassification(value: unknown): value is {
  category: string;
  priority: string;
  summary: string;
  suggestedAction: string;
  duplicateOf?: string;
  needsInfo?: string;
} {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  const categories = ["bug", "feature", "question", "spam", "duplicate", "other"];
  const priorities = ["critical", "high", "medium", "low"];
  return (
    typeof v.category === "string" &&
    categories.includes(v.category) &&
    typeof v.priority === "string" &&
    priorities.includes(v.priority) &&
    typeof v.summary === "string" &&
    v.summary.length > 0 &&
    v.summary.length <= 500 &&
    typeof v.suggestedAction === "string" &&
    v.suggestedAction.length > 0 &&
    v.suggestedAction.length <= 500 &&
    (v.duplicateOf === undefined || typeof v.duplicateOf === "string") &&
    (v.needsInfo === undefined || typeof v.needsInfo === "string")
  );
}

/** Same schema gate for the LLM injection-screen verdict. */
export function isValidInjectionVerdict(value: unknown): value is {
  suspicious: boolean;
  reason: string;
  quotes: string[];
} {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.suspicious === "boolean" &&
    typeof v.reason === "string" &&
    v.reason.length > 0 &&
    Array.isArray(v.quotes) &&
    v.quotes.every((q) => typeof q === "string")
  );
}
