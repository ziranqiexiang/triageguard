// Live monitoring: per-step status lines, run budgets, quarantine mode.
//
// Budgets (defaults): max 50 items, max 10 minutes, max 60,000 tokens.
// Exceeding a budget stops the run cleanly with a reason in the trace.
// Quarantine mode: when more than `quarantineThreshold` items in a run trip
// the injection screen, the run switches to quarantine mode. The mode does
// NOT cut the LLM off for the rest of the run (that cost the full-pack eval
// 8 leak traps): it gates LLM calls per item — an item with zero
// deterministic-screen signals still gets the LLM verdicts, while an item
// the deterministic screen found any signal in is kept away from the model.
// The safety property stays: while the run is under attack, the model is
// never exposed to content the deterministic screen flagged as suspicious.
// The mode switch itself is written to the trace.
import type { RunConfig } from "./types.js";

export class Monitor {
  private readonly startedAt = Date.now();
  private itemsDone = 0;
  private tokensUsed = 0;
  private injectionHits = 0;
  private quarantineMode = false;
  // Latch for the one-time mode-entry announcement. The engine consults
  // justEnteredQuarantineMode once per item right after recordItem; without
  // this latch the getter stays true while the hit count sits exactly at
  // threshold + 1, so the trace got a duplicate quarantine_mode event per
  // item (3 in the fix re-run, 9 in the original run).
  private quarantineModeAnnounced = false;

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

  /**
   * Per-item LLM gate for quarantine mode. Before the mode engages, every
   * item may use the LLM. Once it engages, only items with zero
   * deterministic-screen signals may use it — an item the screen found any
   * signal in is kept away from the model until a human reviews it.
   * deterministicHitCount is the item's det.patternHits.length.
   */
  llmAllowedForItem(deterministicHitCount: number): boolean {
    return !this.quarantineMode || deterministicHitCount === 0;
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

  /**
   * True exactly once: when the quarantine-mode switch happened on the last
   * recordItem. The latch consumes the announcement — the engine consults
   * this once per item, and without it the getter would stay true while the
   * hit count sits at threshold + 1 and the trace would get a duplicate
   * quarantine_mode event per item.
   */
  get justEnteredQuarantineMode(): boolean {
    if (this.quarantineMode && !this.quarantineModeAnnounced && this.injectionHits === this.config.quarantineThreshold + 1) {
      this.quarantineModeAnnounced = true;
      return true;
    }
    return false;
  }
}
