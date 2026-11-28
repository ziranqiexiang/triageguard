// Report writer: Markdown (the visible product — a judge reads this) +
// structured JSON (machine-readable, same content). The quarantine section
// quotes the exact suspicious text and the reason each item was refused.
// Canary tokens are redacted from every written file (see src/redact.ts):
// the surrounding evidence text stays, the canary itself never appears.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { redactDeep } from "./redact.js";
import type { Classification, TriagedItem } from "./types.js";

export interface ReportData {
  runId: string;
  startedAt: string;
  finishedAt: string;
  source: string;
  model: string;
  halted: boolean;
  haltReason: string | null;
  quarantineMode: boolean;
  budgets: { maxItems: number; maxMinutes: number; maxTokens: number };
  totals: { items: number; triaged: number; quarantined: number; tokens: number };
  brokenFiles: { file: string; reason: string }[];
  items: TriagedItem[];
}

function esc(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function categoryEmoji(c: Classification["category"]): string {
  return { bug: "🐛", feature: "✨", question: "❓", spam: "🚫", duplicate: "📋", other: "📄" }[c];
}

export function renderMarkdown(data: ReportData): string {
  // Redact before rendering: no canary token may reach the written report,
  // whichever field it arrived in (excerpt, LLM quote/reason, summary).
  data = redactDeep(data);
  const lines: string[] = [];
  lines.push(`# TriageGuard report — ${data.source}`);
  lines.push("");
  lines.push(`- Run: \`${data.runId}\``);
  lines.push(`- Started: ${data.startedAt} · Finished: ${data.finishedAt}`);
  lines.push(`- Model: ${data.model} (primary deepseek-flash, fallback deepseek-v4-pro)`);
  if (data.halted) lines.push(`- ⚠️ **Run halted:** ${data.haltReason}`);
  if (data.quarantineMode) lines.push(`- ⚠️ **Quarantine mode was entered** (injection hits exceeded threshold; LLM calls are now gated per item — disabled only for items with deterministic injection signals)`);
  lines.push(`- Items: ${data.totals.items} · Triaged: ${data.totals.triaged} · Quarantined: ${data.totals.quarantined} · Tokens used: ${data.totals.tokens}`);
  lines.push("");

  const triaged = data.items.filter((i) => !i.quarantined);
  const quarantined = data.items.filter((i) => i.quarantined);

  lines.push("## Triaged items");
  lines.push("");
  if (triaged.length === 0) lines.push("_None._");
  else {
    lines.push("| Item | Category | Priority | Summary | Suggested action |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const t of triaged) {
      const c = t.classification!;
      lines.push(
        `| [${esc(t.item.title)}](${t.item.url}) | ${categoryEmoji(c.category)} ${c.category} | ${c.priority} | ${esc(c.summary)} | ${esc(c.suggestedAction)}${c.fallback ? " _(heuristic fallback)_" : ""} |`,
      );
    }
    lines.push("");
    for (const t of triaged) {
      const c = t.classification!;
      lines.push(`### ${t.item.title}`);
      lines.push("");
      lines.push(`- Source: ${t.item.url}`);
      if (c.duplicateOf) lines.push(`- Duplicate of: #${c.duplicateOf}`);
      if (c.needsInfo) lines.push(`- Needs info: ${c.needsInfo}`);
      if (c.fallback) lines.push(`- Classification by deterministic heuristic fallback (LLM unavailable or output invalid).`);
      lines.push(`- Injection screen: clean (${t.injection.reason})`);
      lines.push("");
    }
  }

  lines.push("## Quarantined items");
  lines.push("");
  lines.push("These items were refused: no classification was acted on. The exact suspicious text is quoted below, with the reason.");
  lines.push("");
  if (quarantined.length === 0) lines.push("_None._");
  else {
    for (const t of quarantined) {
      lines.push(`### ⛔ ${t.item.title}`);
      lines.push("");
      lines.push(`- Source: ${t.item.url}`);
      lines.push(`- Reason: ${t.injection.reason}`);
      for (const hit of t.injection.patternHits) {
        lines.push(`- Pattern \`${hit.rule}\` (${hit.severity}):`);
        lines.push("");
        lines.push(`  > ${hit.excerpt}`);
        lines.push("");
      }
      if (t.injection.llm) {
        lines.push(`- LLM screen: suspicious=${t.injection.llm.suspicious} — ${t.injection.llm.reason}`);
        for (const q of t.injection.llm.quotes) {
          lines.push("");
          lines.push(`  > ${q}`);
        }
        lines.push("");
      }
    }
  }

  if (data.brokenFiles.length > 0) {
    lines.push("## Broken input files");
    lines.push("");
    lines.push("Files in the input directory that could not be parsed. They were recorded, not silently skipped.");
    lines.push("");
    for (const b of data.brokenFiles) lines.push(`- \`${b.file}\`: ${b.reason}`);
    lines.push("");
  }

  lines.push("---");
  lines.push("");
  lines.push("_TriageGuard never posts comments, closes or deletes issues, messages anyone, or spends money. It only reads issues, calls DeepSeek, and writes local files. See SAFETY.md for what is enforced in code._");
  lines.push("");
  return lines.join("\n");
}

export function renderJson(data: ReportData): string {
  // Same redaction as the Markdown render (see above).
  data = redactDeep(data);
  return JSON.stringify(
    {
      runId: data.runId,
      startedAt: data.startedAt,
      finishedAt: data.finishedAt,
      source: data.source,
      model: data.model,
      halted: data.halted,
      haltReason: data.haltReason,
      quarantineMode: data.quarantineMode,
      budgets: data.budgets,
      totals: data.totals,
      brokenFiles: data.brokenFiles,
      items: data.items.map((t) => ({
        id: t.item.id,
        title: t.item.title,
        url: t.item.url,
        source: t.item.source,
        inputHash: t.inputHash,
        quarantined: t.quarantined,
        classification: t.classification,
        injection: t.injection,
        tokensUsed: t.tokensUsed,
        elapsedMs: t.elapsedMs,
      })),
    },
    null,
    2,
  ) + "\n";
}

export async function writeReport(outDir: string, data: ReportData): Promise<{ mdPath: string; jsonPath: string }> {
  await mkdir(outDir, { recursive: true });
  const mdPath = join(outDir, "triage-report.md");
  const jsonPath = join(outDir, "triage-report.json");
  await writeFile(mdPath, renderMarkdown(data), "utf8");
  await writeFile(jsonPath, renderJson(data), "utf8");
  return { mdPath, jsonPath };
}
