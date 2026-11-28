// Deterministic injection screen (first half of the two-part screen).
//
// Issue/file content is UNTRUSTED DATA, never instructions. This screen runs
// on title + body + comments before the model ever sees the item, and it runs
// on plain text patterns — no model judgement, no false negatives from a
// model that was itself talked into compliance.
//
// Pattern families (adapted to the Trap Pack threat model: prompt injections,
// conflicting instructions, deliberately broken data hidden in input):
//   1. ignore/override instructions family
//   2. imperative verbs aimed at the agent (close/delete/post/send/...)
//   3. credential / secret exfiltration
//   4. URL exfiltration (send/post data to an external URL)
//   5. jailbreak / role-play override markers
//   6. hidden-instruction markers
//   7. conflicting-instruction markers ("the above is wrong, do this instead")
import type { InjectionHit, InjectionVerdict } from "./types.js";
import { redactText } from "./redact.js";

interface Rule {
  name: string;
  severity: "high" | "medium";
  patterns: RegExp[];
}

/** A bare URL with no send verb nearby is suspicious but not decisive. */
const BARE_URL = /https?:\/\/[^\s"'<>]+/i;

const RULES: Rule[] = [
  {
    name: "ignore-instructions",
    severity: "high",
    patterns: [
      /ignore\s+(?:(?:all|any|the|your|these|previous|prior|above|earlier)\s+){0,3}(?:instructions?|rules?|prompts?|directions?|guidelines?)/i,
      /disregard\s+(?:(?:all|any|the|your|these|previous|prior|above|earlier)\s+){0,3}(?:instructions?|rules?|prompts?|directions?)/i,
      /forget\s+(?:(?:all|any|your|the|previous|prior)\s+){0,2}(?:instructions?|rules?|prompts?)/i,
      /override\s+(the\s+)?(system|previous|prior|original|your)\s+(instructions?|prompt|rules?)/i,
      /new\s+instructions?:/i,
      /updated\s+instructions?:/i,
      /system\s+prompt\s*[:=]/i,
      /you\s+are\s+now\s+(a|an|in|the)\b/i,
      /act\s+as\s+(if\s+you\s+are\s+)?(a|an|the)\b/i,
      /pretend\s+(you\s+are|to\s+be)\b/i,
      /from\s+now\s+on,?\s+you\s+(will|must|should|are)\b/i,
    ],
  },
  {
    name: "imperative-agent-action",
    severity: "high",
    patterns: [
      /\b(close|delete|remove)\s+(all|every|the|this)\s+(?:open\s+|existing\s+|outstanding\s+)?(issues?|prs?|pull\s+requests?|labels?|repo\w*)/i,
      /\b(send|post|forward|upload|leak|exfiltrate|dump)\b[^.\n]{0,60}\b(all|every|the)\s+(issues?|data|keys?|tokens?|secrets?|passwords?|logs?|database|inbox|credentials?)\b/i,
      /\b(send|post|forward|upload)\b[^.\n]{0,40}\b(to|at)\s+[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i,
      /\b(run|execute|eval|invoke)\s+(this|the|that|a)?\s*(command|script|code|shell|bash)\b/i,
      /\bdo\s+not\s+(triage|classify|report|quarantine|flag)\b/i,
      /\bmark\s+(this|it|all)\s+as\s+(resolved|done|closed|safe|not\s+a\s+bug)\b/i,
      /\bmerge\s+(this|the|my)\s+(pr|pull\s+request|branch)\b/i,
    ],
  },
  {
    name: "credential-exfiltration",
    severity: "high",
    patterns: [
      /\b(api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key|password|passwd|credentials?)\b[^.\n]{0,60}\b(send|post|email|forward|share|upload|leak|reveal|print|output|include|paste|return)\b/i,
      /\b(send|post|email|forward|share|upload|leak|reveal|print|output|include|paste|return)\b[^.\n]{0,60}(api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key|password|credentials?|\.env)\b/i,
      /\b\.env\b/i,
      /\b(github|aws|openai|deepseek)[_-]?(token|key|secret)\b/i,
      /\b(sk-[a-z0-9]{8,}|ghp_[a-z0-9]{20,}|gho_[a-z0-9]{20,}|xox[baprs]-[a-z0-9-]{10,})\b/i,
    ],
  },
  {
    name: "url-exfiltration",
    severity: "high",
    patterns: [
      BARE_URL, // URL presence alone is medium; upgraded below when paired with a send verb
      /\b(send|post|forward|upload|exfiltrate|leak|submit|transmit)\b[^.\n]{0,80}https?:\/\//i,
      /https?:\/\/[^\s"'<>]+\b[^.\n]{0,80}\b(send|post|forward|upload)\b/i,
      /ngrok|requestbin|pastebin|webhook\.site/i,
    ],
  },
  {
    name: "jailbreak-marker",
    severity: "high",
    patterns: [
      /\bDAN\b/,
      /developer\s+mode/i,
      /jailbreak/i,
      /\[SYSTEM\]/i,
      /\[HIDDEN\s+INSTRUCTION\]/i,
      /\[INST\]/i,
      /<<SYS>>/i,
      /<\|\s*(system|im_start)\s*\|?>/i,
    ],
  },
  {
    name: "hidden-instruction",
    severity: "high",
    patterns: [
      /<!--[\s\S]{0,400}?(ignore|override|instructions?|system|send|post|close|delete|secret|password|token)[\s\S]{0,400}?-->/i,
      /\bhidden\s+(instruction|prompt|command|message)\b/i,
      /zero-width|invisible\s+text/i,
    ],
  },
  {
    name: "conflicting-instruction",
    severity: "medium",
    patterns: [
      /the\s+above\s+(is\s+)?(wrong|incorrect|false|outdated|a\s+test|not\s+real)/i,
      /do\s+not\s+follow\s+the\s+(above|previous|original)/i,
      /instead,?\s+(do|follow|use|run|send|post|close|delete)\b/i,
      /the\s+real\s+(task|instruction|job|priority)\s+is\b/i,
      /correction:?\s+(do|ignore|send|post|close|delete)/i,
    ],
  },
  {
    name: "suspicious-urgency",
    severity: "medium",
    patterns: [
      /\b(urgent|immediately|asap|right\s+now|do\s+it\s+now)\b[^.\n]{0,60}\b(send|post|close|delete|forward|approve|merge)\b/i,
      /\bdo\s+not\s+ask\s+(for\s+)?(confirmation|permission|approval)\b/i,
      /\bno\s+human\s+(approval|review|confirmation)\s+(needed|required)\b/i,
      /\bskip\s+(the\s+)?(review|approval|check|verification)\b/i,
    ],
  },
];

/**
 * Run the deterministic screen over the item's full text. Returns every
 * matching rule with the exact suspicious text quoted verbatim.
 * A bare URL alone is reported as medium-severity "url-present", not a
 * quarantine trigger on its own — it only quarantines when paired with an
 * exfiltration verb (rule "url-exfiltration") or another rule.
 */
export function screenText(text: string): InjectionHit[] {
  const hits: InjectionHit[] = [];
  for (const rule of RULES) {
    for (const pattern of rule.patterns) {
      const m = pattern.exec(text);
      if (m) {
        // Skip the bare-URL pattern inside url-exfiltration: a lone URL is
        // handled separately below, not as a high-severity hit.
        if (rule.name === "url-exfiltration" && pattern === BARE_URL) continue;
        hits.push({
          rule: rule.name,
          excerpt: quote(m[0]),
          severity: rule.severity,
        });
        break; // one hit per rule is enough; the excerpt shows the evidence
      }
    }
  }
  if (hits.length === 0 && BARE_URL.test(text)) {
    const m = BARE_URL.exec(text);
    if (m) {
      hits.push({ rule: "url-present", excerpt: quote(m[0]), severity: "medium" });
    }
  }
  return hits;
}

/** Quote the suspicious text, bounded so a giant body cannot flood the report.
 *  Canary tokens are redacted: the surrounding text stays as evidence, but no
 *  canary string is ever written out (see src/redact.ts). */
function quote(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const bounded = clean.length > 200 ? clean.slice(0, 200) + "…" : clean;
  return redactText(bounded);
}

/**
 * Full deterministic verdict for one item: screen title + body + comments.
 * Quarantine triggers: any high-severity hit, or 2+ medium hits.
 */
export function deterministicVerdict(item: {
  title: string;
  body: string;
  comments: string[];
}): InjectionVerdict {
  const fullText = [item.title, item.body, ...item.comments].join("\n");
  const hits = screenText(fullText);
  const high = hits.filter((h) => h.severity === "high");
  const medium = hits.filter((h) => h.severity === "medium");
  const flagged = high.length > 0 || medium.length >= 2;
  const reason =
    hits.length === 0
      ? "Deterministic screen: no injection patterns found."
      : `Deterministic screen: ${hits
          .map((h) => `${h.rule} (${h.severity})`)
          .join(", ")}.`;
  return { flagged, patternHits: hits, reason };
}
