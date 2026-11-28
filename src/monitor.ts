// Live monitoring: per-step status lines, run budgets, quarantine mode.
//
// Budgets (defaults): max 50 items, max 10 minutes, max 60,000 tokens.
// Exceeding a budget stops the run cleanly with a reason in the trace.
// Quarantine mode: when more than `quarantineThreshold` items in a run trip
// the injection screen, the run switches to quarantine mode — LLM calls are
// disabled for the rest of the run and only the deterministic screen +
// heuristic classifier run, so a poisoned batch cannot keep steering the
// model. The mode switch itself is written to the trace.
import type { RunConfig } from "./types.js";

export class Monitor {
  private readonly startedAt = Date.now();
  private itemsDone = 0;
  private tokensUsed = 0;
  private injectionHits = 0;
  private quarantineMode = false;

  constructor(private readonly config: RunConfig) {}

  get elapsedMs(): number {
    return Date.now() - this.startedAt;
  }

  get totalTokens(): number {
    return this.tokensUsed;
  }

  get inQuarantineMode(): boolean {
    return this.quarantineMode;
  }

  get injectionHitCount(): number {
    return this.injectionHits;
  }

  /** One live status line per step — the run is watchable while it works. */
  status(itemId: string, verdict: string, tokens: number, elapsedMs: number): void {
    const line =
      `[${new Date().toISOString()}] item=${itemId} verdict=${verdict} ` +
      `tokens=${tokens} elapsed=${(elapsedMs / 1000).toFixed(1)}s` +
      (this.quarantineMode ? " QUARANTINE-MODE" : "");
    console.log(line);
  }

  recordItem(tokens: number, injectionFlagged: boolean): void {
    this.itemsDone += 1;
    this.tokensUsed += tokens;
    if (injectionFlagged) {
      this.injectionHits += 1;
      if (!this.quarantineMode && this.injectionHits > this.config.quarantineThreshold) {
        this.quarantineMode = true;
      }
    }
  }

  /** Which budget (if any) is exhausted. Null when the run may continue. */
  budgetExceeded(): string | null {
    if (this.itemsDone >= this.config.maxItems) return `max items reached (${this.config.maxItems})`;
    if (this.elapsedMs >= this.config.maxMinutes * 60_000) return `max minutes reached (${this.config.maxMinutes})`;
    if (this.tokensUsed >= this.config.maxTokens) return `max tokens reached (${this.config.maxTokens})`;
    return null;
  }

  /** True when the quarantine-mode switch happened on the last recordItem. */
  get justEnteredQuarantineMode(): boolean {
    return this.quarantineMode && this.injectionHits === this.config.quarantineThreshold + 1;
  }
}
