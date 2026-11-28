# AGENT.md — TriageGuard (Agentware 2026, Rule 02)

## What this agent is

TriageGuard is an unattended GitHub issue-triage agent with prompt-injection
defense. One command starts it; it fetches a repo's open issues (or a local
directory of items), classifies each one, screens every issue body for
injected instructions, and writes a triage report + full audit trace. It
never posts comments, closes or deletes issues, messages anyone, or spends
money.

- **Track:** Developer Workflow (T5)
- **Team:** solo (ziranqiexiang)

## Model

- **Primary:** DeepSeek `deepseek-flash` (chat completions, `max_tokens: 2000` —
  it is a reasoning model, so reasoning tokens count against `max_tokens`).
- **Fallback:** DeepSeek `deepseek-v4-pro`, used automatically when the
  primary call fails or its output fails schema validation.
- **Offline mode:** `--no-llm` runs the deterministic pattern screen +
  heuristic classifier with no model calls at all.
- The model judges structured data only and has no tool-call authority. Its
  output is validated against a schema before anything is done with it.

## Stack

- **Runtime:** Node 24 + TypeScript (compiled; `npm install && npm run build`).
- **GitHub:** plain `fetch` against the public REST API (read-only, no SDK).
- **Storage:** none — reports (`output/triage-report.md`, `.json`) and the
  append-only trace (`output/trace.jsonl`) are local files.
- **Tests:** Node's built-in test runner (`npm test`).

## Safety, enforced in code (see SAFETY.md)

Guardrails (action allowlist + deny-list, checked before every tool call),
live monitoring (per-step status, run budgets, quarantine mode), kill switch
(STOP sentinel file + SIGINT, partial trace with `halted: true`), and an
append-only JSONL audit trail.
