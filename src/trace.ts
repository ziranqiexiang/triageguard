// Audit trail: append-only JSONL trace. Every run writes one line per event:
// what it saw (input hash), what it decided, which tool it called, what came
// back (result hash), safety verdicts, and halt events. Human-readable; the
// trace is the receipt a judge reads.
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { TraceEvent, TraceEventType } from "./types.js";

export class TraceWriter {
  private seq = 0;
  private readonly path: string;
  private readonly runId: string;

  constructor(tracePath: string, runId: string) {
    this.path = tracePath;
    this.runId = runId;
  }

  async init(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    // Truncate any stale trace for this output dir at run start so a run's
    // trace is exactly that run (append-only within the run).
    await writeFile(this.path, "", "utf8");
  }

  async event(
    type: TraceEventType,
    detail: Record<string, unknown>,
    itemId?: string,
  ): Promise<TraceEvent> {
    const ev: TraceEvent = {
      seq: this.seq++,
      ts: new Date().toISOString(),
      runId: this.runId,
      type,
      ...(itemId !== undefined ? { itemId } : {}),
      detail,
    };
    await appendFile(this.path, JSON.stringify(ev) + "\n", "utf8");
    return ev;
  }
}
