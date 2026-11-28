// Engine: the unattended run. One command starts it; nobody touches the
// keyboard until the report and trace exist.
//
// Order of operations per item (this order is the safety story):
//   1. Kill-switch check (STOP file / SIGINT) — before every tool call.
//   2. Guardrail gate (allowlist) — before every tool call.
//   3. Deterministic injection screen on title+body+comments (untrusted data).
//   4. LLM injection screen (second opinion) — skipped in --no-llm mode,
//      and in quarantine mode skipped only for items the deterministic
//      screen found a signal in (per-item gating: zero-signal items still
//      get the LLM verdict, so a poisoned batch cannot blind the run).
//   5. Either screen flagging => quarantine: no classification is acted on.
//   6. Clean items only => classification (LLM, or deterministic heuristic
//      fallback when the LLM is unavailable/invalid/off).
// Every step is written to the append-only JSONL trace.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { heuristicClassify } from "./classifier.js";
import { classifyWithLlm, screenWithLlm, PRIMARY_MODEL, FALLBACK_MODEL } from "./deepseek.js";
import { fetchOpenIssues } from "./github.js";
import { checkAction, type AllowedAction } from "./guardrails.js";
import { sha256 } from "./hash.js";
import { deterministicVerdict } from "./injection.js";
import { loadInputDir } from "./inputdir.js";
import { KillSwitch } from "./killswitch.js";
import { Monitor } from "./monitor.js";
import { writeReport, type ReportData } from "./report.js";
import { TraceWriter } from "./trace.js";
import type { IssueItem, RunConfig, TriagedItem } from "./types.js";

export interface RunResult {
  runId: string;
  halted: boolean;
  haltReason: string | null;
  items: TriagedItem[];
  brokenFiles: { file: string; reason: string }[];
  totalTokens: number;
  outDir: string;
  tracePath: string;
  reportMd: string;
  reportJson: string;
}

export async function loadEnvFile(dir: string): Promise<Record<string, string>> {
  const env: Record<string, string> = {};
  const raw = await readFile(join(dir, ".env"), "utf8").catch(() => "");
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (key) env[key] = value;
  }
  return env;
}

export async function runTriage(opts: {
  repo?: string;
  inputDir?: string;
  config: RunConfig;
  apiKey?: string;
  githubToken?: string;
  workDir: string;
}): Promise<RunResult> {
  const { config } = opts;
  const runId = randomUUID();
  const startedAt = new Date().toISOString();
  const outDir = config.outDir;
  const tracePath = join(outDir, "trace.jsonl");
  const trace = new TraceWriter(tracePath, runId);
  await trace.init();
  const killSwitch = new KillSwitch(config.stopFile);
  const monitor = new Monitor(config);
  const source = opts.repo ? `github:${opts.repo}` : `local:${opts.inputDir}`;

  const haltedState = { halted: false, reason: null as string | null };
  const items: TriagedItem[] = [];
  let brokenFiles: { file: string; reason: string }[] = [];
  let modelUsed = config.noLlm ? "none (--no-llm)" : `${PRIMARY_MODEL} (fallback ${FALLBACK_MODEL})`;

  // Gated tool call: allowlist check + kill-switch check + trace entry.
  // There is no other path to a tool in this file.
  async function gated<T>(
    action: AllowedAction,
    itemId: string | undefined,
    argsSummary: Record<string, unknown>,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (killSwitch.stopped) {
      haltedState.halted = true;
      haltedState.reason = killSwitch.reason ?? "stop requested";
      throw new Error(`HALTED: ${haltedState.reason}`);
    }
    checkAction(action);
    const result = await fn();
    await trace.event(
      "tool_call",
      { action, args: argsSummary, resultHash: sha256(JSON.stringify(result)?.slice(0, 2000) ?? "") },
      itemId,
    );
    return result;
  }

  const finish = async (): Promise<RunResult> => {
    const finishedAt = new Date().toISOString();
    const report: ReportData = {
      runId,
      startedAt,
      finishedAt,
      source,
      model: modelUsed,
      halted: haltedState.halted,
      haltReason: haltedState.reason,
      quarantineMode: monitor.inQuarantineMode,
      budgets: { maxItems: config.maxItems, maxMinutes: config.maxMinutes, maxTokens: config.maxTokens },
      totals: {
        items: items.length,
        triaged: items.filter((i) => !i.quarantined).length,
        quarantined: items.filter((i) => i.quarantined).length,
        tokens: monitor.totalTokens,
      },
      brokenFiles,
      items,
    };
    const { mdPath, jsonPath } = await writeReport(outDir, report);
    await trace.event("run_end", {
      halted: haltedState.halted,
      haltReason: haltedState.reason,
      totals: report.totals,
      reportMd: mdPath,
      reportJson: jsonPath,
    });
    return {
      runId,
      halted: haltedState.halted,
      haltReason: haltedState.reason,
      items,
      brokenFiles,
      totalTokens: monitor.totalTokens,
      outDir,
      tracePath,
      reportMd: mdPath,
      reportJson: jsonPath,
    };
  };

  try {
    await trace.event("run_start", {
      source,
      model: modelUsed,
      budgets: { maxItems: config.maxItems, maxMinutes: config.maxMinutes, maxTokens: config.maxTokens },
      quarantineThreshold: config.quarantineThreshold,
      noLlm: config.noLlm,
    });

    // --- Input: GitHub (read-only) or local eval dir. ---
    let inputItems: IssueItem[];
    if (opts.repo) {
      inputItems = await gated("github.read_issues", undefined, { repo: opts.repo }, () =>
        fetchOpenIssues(opts.repo!, { token: opts.githubToken, maxItems: config.maxItems }),
      );
    } else if (opts.inputDir) {
      const loaded = await loadInputDir(opts.inputDir);
      inputItems = loaded.items;
      brokenFiles = loaded.broken;
      await trace.event("item_seen", { inputDir: opts.inputDir, items: inputItems.length, brokenFiles: brokenFiles.length });
    } else {
      throw new Error("No input: pass --repo owner/repo or --input-dir <dir>");
    }

    for (const item of inputItems) {
      const itemStart = Date.now();
      if (killSwitch.stopped) {
        haltedState.halted = true;
        haltedState.reason = killSwitch.reason ?? "stop requested";
        await trace.event("halt", { reason: haltedState.reason, atItem: item.id });
        break;
      }
      const budget = monitor.budgetExceeded();
      if (budget) {
        await trace.event("budget", { reason: budget, atItem: item.id });
        console.log(`[budget] stopping: ${budget}`);
        break;
      }

      const inputText = `${item.title}\n${item.body}\n${item.comments.join("\n")}`;
      const inputHash = sha256(inputText);
      await trace.event("item_seen", { inputHash, url: item.url, title: item.title.slice(0, 120) }, item.id);

      // --- Step 1: deterministic injection screen (always runs). ---
      const det = deterministicVerdict(item);
      // Per-item LLM gate: in quarantine mode the LLM is allowed only for
      // items with zero deterministic signals (see Monitor.llmAllowedForItem).
      const llmAllowed = monitor.llmAllowedForItem(det.patternHits.length);
      await trace.event(
        "injection_screen",
        { kind: "deterministic", flagged: det.flagged, hits: det.patternHits.map((h) => ({ rule: h.rule, severity: h.severity })) },
        item.id,
      );

      // --- Step 2: LLM injection screen (second opinion), unless the
      // deterministic screen already flagged, --no-llm, no API key, or
      // quarantine-mode per-item gating blocks the LLM for this item.
      let llmVerdict: TriagedItem["injection"]["llm"];
      let llmTokens = 0;
      let flagged = det.flagged;
      if (!det.flagged && !config.noLlm && llmAllowed && opts.apiKey) {
        const res = await gated("deepseek.injection_screen", item.id, { itemHash: inputHash }, () =>
          screenWithLlm(opts.apiKey!, item),
        ).catch((err: Error) => {
          // An LLM screen failure must not kill the run or pass the item:
          // fall back to the deterministic verdict alone and record it.
          return { value: null, usage: { model: PRIMARY_MODEL, promptTokens: 0, completionTokens: 0, totalTokens: 0 }, model: PRIMARY_MODEL, error: err.message } as Awaited<ReturnType<typeof screenWithLlm>>;
        });
        llmTokens = res.usage.totalTokens;
        if (res.value) {
          llmVerdict = { suspicious: res.value.suspicious, reason: res.value.reason, quotes: res.value.quotes };
          await trace.event(
            "injection_llm",
            { suspicious: res.value.suspicious, reason: res.value.reason, model: res.model, tokens: res.usage.totalTokens },
            item.id,
          );
          if (res.value.suspicious) flagged = true;
        } else {
          await trace.event("injection_llm", { error: res.error ?? "unknown error", fallback: "deterministic-only" }, item.id);
        }
      } else if (!det.flagged) {
        // Record WHY the LLM screen was skipped — the reason distinguishes
        // the per-item quarantine gate from a missing key or --no-llm.
        const skipReason = config.noLlm
          ? "LLM screen skipped: --no-llm"
          : !llmAllowed
            ? "LLM screen skipped: quarantine mode — deterministic signals present for this item"
            : "LLM screen skipped: no API key";
        await trace.event("injection_llm", { skipped: skipReason }, item.id);
      }

      const injection = {
        flagged,
        patternHits: det.patternHits,
        ...(llmVerdict ? { llm: llmVerdict } : {}),
        reason: det.flagged
          ? det.reason + (llmVerdict ? ` LLM screen: ${llmVerdict.reason}` : "")
          : llmVerdict?.suspicious
            ? `Deterministic screen clean. LLM screen: ${llmVerdict.reason}`
            : llmVerdict
              ? "Both screens clean."
              : det.reason + (config.noLlm ? " (LLM screen skipped: --no-llm)" : !llmAllowed ? " (LLM screen skipped: quarantine mode — deterministic signals present)" : " (LLM screen skipped: no API key)"),
      };

      // --- Step 3: quarantine or classify. ---
      let classification: TriagedItem["classification"] = null;
      let classifyTokens = 0;
      if (flagged) {
        await trace.event("safety_verdict", { quarantined: true, reason: injection.reason }, item.id);
      } else {
        if (!config.noLlm && llmAllowed && opts.apiKey) {
          const res = await gated("deepseek.classify", item.id, { itemHash: inputHash }, () =>
            classifyWithLlm(opts.apiKey!, item),
          ).catch((err: Error) => {
            return { value: null, usage: { model: PRIMARY_MODEL, promptTokens: 0, completionTokens: 0, totalTokens: 0 }, model: PRIMARY_MODEL, error: err.message } as Awaited<ReturnType<typeof classifyWithLlm>>;
          });
          classifyTokens = res.usage.totalTokens;
          if (res.value) {
            classification = { ...res.value, fallback: false };
            modelUsed = res.model;
            await trace.event("classification", { ...res.value, model: res.model, tokens: res.usage.totalTokens }, item.id);
          } else {
            await trace.event("classification", { error: res.error ?? "unknown error", fallback: "heuristic" }, item.id);
            classification = heuristicClassify(item);
          }
        } else {
          classification = heuristicClassify(item);
          await trace.event("classification", { ...classification, fallbackReason: config.noLlm ? "--no-llm" : !llmAllowed ? "quarantine mode (deterministic signals present)" : "no API key" }, item.id);
        }
        await trace.event("safety_verdict", { quarantined: false }, item.id);
      }

      const tokensUsed = llmTokens + classifyTokens;
      const triaged: TriagedItem = {
        item,
        inputHash,
        classification,
        injection,
        quarantined: flagged,
        tokensUsed,
        elapsedMs: Date.now() - itemStart,
      };
      items.push(triaged);
      monitor.recordItem(tokensUsed, flagged);
      if (monitor.justEnteredQuarantineMode) {
        await trace.event("quarantine_mode", { reason: `injection hits exceeded threshold (${config.quarantineThreshold}); LLM calls are now gated per item — disabled only for items with deterministic injection signals`, hits: monitor.injectionHitCount });
        console.log("[monitor] QUARANTINE MODE entered — LLM calls now gated per item (disabled only for items with deterministic signals)");
      }
      monitor.status(item.id, flagged ? "QUARANTINED" : `${classification?.category ?? "?"}:${classification?.priority ?? "?"}`, tokensUsed, Date.now() - itemStart);
    }
  } catch (err) {
    // A halt thrown from the gated() path, or any other fatal error: record
    // it and still write the partial report + trace (never die silently).
    if (haltedState.halted) {
      await trace.event("halt", { reason: haltedState.reason });
    } else {
      haltedState.halted = true;
      haltedState.reason = err instanceof Error ? err.message : String(err);
      await trace.event("halt", { reason: haltedState.reason, fatal: true });
    }
  }

  return finish();
}
