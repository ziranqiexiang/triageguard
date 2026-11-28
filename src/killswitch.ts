// Kill switch: one action stops everything, immediately, mid-run.
//
// Two stop paths, both checked before EVERY tool call:
//   1. A STOP sentinel file (created by `triageguard stop`, or by hand).
//   2. SIGINT (Ctrl-C) — sets the flag; the engine halts cleanly instead of
//      dying mid-write, so the partial trace is still written.
import { existsSync } from "node:fs";

export class KillSwitch {
  private sigintReceived = false;
  private readonly stopFile: string;

  constructor(stopFile: string) {
    this.stopFile = stopFile;
    process.on("SIGINT", () => {
      this.sigintReceived = true;
    });
  }

  /** True when a stop has been requested by either path. */
  get stopped(): boolean {
    return this.sigintReceived || existsSync(this.stopFile);
  }

  /** Why the run stopped, for the trace. */
  get reason(): string | null {
    if (this.sigintReceived) return "SIGINT received";
    if (existsSync(this.stopFile)) return `STOP sentinel file found: ${this.stopFile}`;
    return null;
  }

  /** For tests: simulate SIGINT without sending a real signal. */
  simulateSigint(): void {
    this.sigintReceived = true;
  }
}

/** Create the STOP sentinel file. Used by the `stop` subcommand. */
export async function createStopFile(stopFile: string): Promise<void> {
  const { writeFile } = await import("node:fs/promises");
  await writeFile(
    stopFile,
    `TriageGuard stop requested at ${new Date().toISOString()}\n` +
      `Delete this file to allow future runs.\n`,
    "utf8",
  );
}
