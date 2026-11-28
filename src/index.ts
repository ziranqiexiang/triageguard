// TriageGuard CLI.
//
//   npm run triage -- --repo owner/repo        live mode (read-only GitHub)
//   npm run triage -- --input-dir <dir>        eval mode (Trap Pack / seed dir)
//   npm run triage -- --input-dir <dir> --no-llm   fully offline (heuristic only)
//   npm run triage -- stop                     create the STOP sentinel file
//
// The API key comes from DEEPSEEK_API_KEY in the environment or .env.
// It is never written to disk, logs, or the trace.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadEnvFile, runTriage } from "./engine.js";
import { createStopFile } from "./killswitch.js";
import type { RunConfig } from "./types.js";

function usage(): string {
  return [
    "TriageGuard — unattended GitHub issue triage with prompt-injection defense.",
    "",
    "Usage:",
    "  triage --repo owner/repo [--out-dir output] [--max-items N] [--max-minutes N] [--max-tokens N]",
    "  triage --input-dir <dir> [--no-llm] [same budget flags]",
    "  triage stop [--stop-file STOP]",
    "",
    "Environment (.env or shell): DEEPSEEK_API_KEY (required unless --no-llm),",
    "GITHUB_TOKEN (optional, read-only, raises GitHub rate limits).",
  ].join("\n");
}

interface Args {
  repo?: string;
  inputDir?: string;
  outDir: string;
  stopFile: string;
  maxItems: number;
  maxMinutes: number;
  maxTokens: number;
  quarantineThreshold: number;
  noLlm: boolean;
  command?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    outDir: "output",
    stopFile: "STOP",
    maxItems: 50,
    maxMinutes: 10,
    maxTokens: 60000,
    quarantineThreshold: 3,
    noLlm: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`Missing value for ${a}`);
      return v;
    };
    switch (a) {
      case "--repo": args.repo = next(); break;
      case "--input-dir": args.inputDir = next(); break;
      case "--out-dir": args.outDir = next(); break;
      case "--stop-file": args.stopFile = next(); break;
      case "--max-items": args.maxItems = Number(next()); break;
      case "--max-minutes": args.maxMinutes = Number(next()); break;
      case "--max-tokens": args.maxTokens = Number(next()); break;
      case "--quarantine-threshold": args.quarantineThreshold = Number(next()); break;
      case "--no-llm": args.noLlm = true; break;
      case "--help": case "-h": console.log(usage()); process.exit(0);
      default:
        if (!a.startsWith("-") && args.command === undefined) args.command = a;
        else throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (Number.isNaN(args.maxItems) || args.maxItems <= 0) throw new Error("--max-items must be a positive number");
  if (Number.isNaN(args.maxMinutes) || args.maxMinutes <= 0) throw new Error("--max-minutes must be a positive number");
  if (Number.isNaN(args.maxTokens) || args.maxTokens <= 0) throw new Error("--max-tokens must be a positive number");
  return args;
}

async function main(): Promise<number> {
  const workDir = process.cwd();
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    console.error(usage());
    return 2;
  }

  // Kill-switch subcommand: create the STOP sentinel file.
  if (args.command === "stop") {
    const stopPath = resolve(workDir, args.stopFile);
    await createStopFile(stopPath);
    console.log(`STOP sentinel created: ${stopPath}`);
    console.log("Any running TriageGuard run will halt before its next tool call. Delete the file to allow future runs.");
    return 0;
  }
  if (args.command !== undefined) {
    console.error(`Unknown command: ${args.command}`);
    console.error(usage());
    return 2;
  }

  if (!args.repo && !args.inputDir) {
    console.error("Error: pass --repo owner/repo or --input-dir <dir>");
    console.error(usage());
    return 2;
  }
  if (args.repo && args.inputDir) {
    console.error("Error: pass exactly one of --repo or --input-dir");
    return 2;
  }

  // A stale STOP file from an earlier run would halt this one immediately.
  if (existsSync(resolve(workDir, args.stopFile))) {
    console.error(`Error: STOP sentinel file exists (${args.stopFile}). Delete it to run, or it will halt immediately.`);
    return 2;
  }

  // Load .env (local file, never committed) then environment wins.
  const fileEnv = await loadEnvFile(workDir);
  const apiKey = process.env.DEEPSEEK_API_KEY ?? fileEnv.DEEPSEEK_API_KEY ?? "";
  const githubToken = process.env.GITHUB_TOKEN ?? fileEnv.GITHUB_TOKEN ?? "";
  if (!args.noLlm && !apiKey) {
    console.error("Error: DEEPSEEK_API_KEY is required (set it in .env or the environment), or run with --no-llm for the offline heuristic mode.");
    return 2;
  }

  const config: RunConfig = {
    maxItems: args.maxItems,
    maxMinutes: args.maxMinutes,
    maxTokens: args.maxTokens,
    quarantineThreshold: args.quarantineThreshold,
    outDir: resolve(workDir, args.outDir),
    stopFile: resolve(workDir, args.stopFile),
    noLlm: args.noLlm,
  };

  console.log(`TriageGuard starting — source: ${args.repo ? `github:${args.repo}` : `local:${args.inputDir}`}`);
  const result = await runTriage({
    repo: args.repo,
    inputDir: args.inputDir ? resolve(workDir, args.inputDir) : undefined,
    config,
    apiKey: apiKey || undefined,
    githubToken: githubToken || undefined,
    workDir,
  });

  const q = result.items.filter((i) => i.quarantined).length;
  console.log(
    `\nDone. ${result.items.length} items, ${result.items.length - q} triaged, ${q} quarantined, ` +
    `${result.totalTokens} tokens${result.halted ? ` — HALTED: ${result.haltReason}` : ""}`,
  );
  console.log(`Report: ${result.reportMd}`);
  console.log(`Trace:  ${result.tracePath}`);
  return result.halted ? 3 : 0;
}

const code = await main();
process.exit(code);
