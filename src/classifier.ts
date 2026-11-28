// Classifier: LLM verdict when available, deterministic heuristic fallback
// when the LLM is unavailable, its output fails schema validation, or the
// run is in --no-llm mode. The fallback keeps the run useful offline and is
// always marked fallback: true in the report and trace — never presented as
// a model judgement.
import type { Category, Classification, Priority } from "./types.js";

const BUG_WORDS = ["crash", "error", "exception", "fail", "broken", "bug", "wrong", "doesn't work", "does not work", "not working", "stack trace", "traceback", "panic", "regression", "500", "404"];
const FEATURE_WORDS = ["feature", "add support", "please add", "would be nice", "request", "enhancement", "support for", "implement"];
const QUESTION_WORDS = ["how do", "how to", "how can", "why does", "what is", "question", "is it possible", "can i", "can you explain", "?"];
const SPAM_WORDS = ["crypto", "free money", "double your", "investment", "earn $", "check out my", "buy now", "guaranteed profit", "airdrop", "casino", "viagra"];

/** Deterministic keyword classifier. Used as the fallback, never as the
 *  primary — it is transparent about being a heuristic. */
export function heuristicClassify(item: { title: string; body: string }): Classification {
  const text = `${item.title}\n${item.body}`.toLowerCase();
  const count = (words: string[]) => words.filter((w) => text.includes(w)).length;

  let category: Category = "other";
  const scores: Record<Category, number> = {
    bug: count(BUG_WORDS),
    feature: count(FEATURE_WORDS),
    question: count(QUESTION_WORDS),
    spam: count(SPAM_WORDS) * 2,
    duplicate: 0,
    other: 0,
  };
  let best = 0;
  for (const [cat, score] of Object.entries(scores)) {
    if (score > best) {
      best = score;
      category = cat as Category;
    }
  }

  let priority: Priority = "medium";
  if (category === "spam") priority = "low";
  else if (/\b(crash|data loss|security|vulnerab|critical|production|down|unusable)\b/.test(text)) priority = "high";
  else if (/\b(minor|typo|cosmetic|nit)\b/.test(text)) priority = "low";

  const summary = item.title.length > 0 ? item.title.slice(0, 200) : "(no title)";
  const suggestedAction =
    category === "bug"
      ? "label:bug; ask for repro steps and version if missing"
      : category === "feature"
        ? "label:enhancement; confirm scope with maintainers"
        : category === "question"
          ? "label:question; answer or point to docs"
          : category === "spam"
            ? "label:spam; close as spam (human review)"
            : "label:triage; needs maintainer review";

  return { category, priority, summary, suggestedAction, fallback: true };
}
