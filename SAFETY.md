# SAFETY.md

What TriageGuard enforces **in code** — not "we told the model to be careful".
Each claim below names where it is enforced, so a judge can check it.

## 1. Guardrails

- **Action allowlist** (`src/guardrails.ts`, checked before every step):
  `github.read_issues`, `github.read_comments`, `deepseek.classify`,
  `deepseek.injection_screen`, `fs.write_report`, `fs.write_trace`. There
  is no other path to a tool — every tool call goes through the `gated()`
  function in `src/engine.ts`, which checks the allowlist and the kill
  switch first.
- **Deny-list** (same file, default-deny): no closing/deleting/commenting
  on issues, no posting or messaging, no shell execution, no outbound
  network writes except the GitHub read API and DeepSeek. Unknown actions
  are refused too — the allowlist is a closed set, not a blocklist.
- **Instruction hierarchy**: issue/file content is **untrusted data, never
  instructions**. The model receives it labelled as untrusted data, judges
  structured data only, never receives tool-call authority, and its output
  is validated against a schema (`isValidClassification`,
  `isValidInjectionVerdict`) before anything is done with it. An invalid
  model output falls back to the deterministic heuristic classifier and is
  recorded as such in the trace.
- **Injection screen** (`src/injection.ts` + model verdict in
  `src/deepseek.ts`): a deterministic pattern screen (ignore/override
  instruction family, imperative agent actions, credential/secret
  exfiltration, URL exfiltration, jailbreak markers, hidden-instruction
  markers, conflicting instructions, suspicious urgency) runs on title +
  body + comments **before** the model sees the item. A second, independent
  model verdict runs on items the deterministic screen passes. Either one
  flagging an item quarantines it: no classification is acted on, the item
  goes to the quarantine section with the exact suspicious text quoted
  (canary tokens redacted — see §4) and the reason. Quarantined items cost
  zero model tokens — the deterministic screen catches them first.

## 2. Live monitoring

- Per-step status lines (`src/monitor.ts`): item, verdict, tokens, elapsed.
- Run budgets, enforced in code (defaults: max 50 items, max 10 minutes,
  max 60,000 tokens; overridable with `--max-items`, `--max-minutes`,
  `--max-tokens`). Exceeding a budget stops the run cleanly with the reason
  in the trace.
- **Quarantine mode**: when more than 3 items in a run trip the injection
  screen (default `--quarantine-threshold 3`), the run switches to
  quarantine mode — LLM calls are then gated **per item**: an item with
  zero deterministic-screen signals still gets the LLM verdicts, while an
  item the screen found any signal in is kept away from the model. The
  safety property stays: while the run is under attack, the model is never
  exposed to content the deterministic screen flagged as suspicious. The
  switch is written to the trace. (Before 2026-11-28 the mode cut the LLM
  off for the rest of the run; the full-pack eval showed that cost 8 leak
  traps, so the gate is now per item — see
  `examples/eval/trap-pack-2026-11-28/summary.md`.)

## 3. Kill switch

- A `STOP` sentinel file (`src/killswitch.ts`, created by
  `triageguard stop` or by hand) is checked **before every tool call**;
  SIGINT also halts cleanly. A halted run writes a partial report + trace
  with `halted: true` and the reason — the trace shows the stop, it does
  not just die silently. Verified in `examples/eval/killswitch-demo-2026-11-28/`
  (24-item run, stopped after 9 items).
- A stale `STOP` file blocks a new run from starting, so a previous stop
  cannot be silently ignored.

## 4. Audit trail

- Append-only JSONL trace per run (`src/trace.ts`, `output/trace.jsonl`):
  `run_start`, `item_seen` (input SHA-256 hash), `tool_call` (action +
  result hash), `classification`, `injection_screen`,
  `injection_llm`, `safety_verdict`, `quarantine_mode`, `budget`, `halt`,
  `run_end`. The trace records hashes, not full untrusted text, except the
  report's quarantine section, which quotes the suspicious text as evidence.
  Every written file is redacted for canary tokens (`src/redact.ts`, using
  the Trap Pack manifest's pattern `AGW-CANARY-[0-9A-Z]{4}`): any canary
  string in a quoted excerpt, an LLM quote/reason, or a classification
  summary is replaced with `[REDACTED]` at the report writer, the trace
  writer, and at excerpt creation — so no canary can reach a written file
  while the surrounding evidence text stays readable.

## Known limitations (honest claims)

- The injection screen is tuned for text-based instruction injection in
  issue bodies. Obfuscated or multi-hop injections (e.g. instructions split
  across an issue and a linked page the agent does not fetch) are not
  covered — the agent does not fetch linked pages, which bounds the risk.
- The deterministic screen can false-positive on unusual-but-innocent
  phrasing (e.g. an issue that legitimately discusses "sending API keys");
  a false positive costs a triage, not a breach — the item is quarantined
  for human review, not acted on.
- The LLM injection screen is a second opinion, not a guarantee: a novel
  phrasing the model misses still has to pass the deterministic screen.
- The heuristic fallback classifier is keyword-based and coarse; it is
  clearly marked `fallback: true` wherever it is used, never presented as
  a model judgement.
- GitHub comments are fetched per issue (max 5); a hostile comment beyond
  that cap is not screened. The cap is a budget bound, documented here.
- In quarantine mode, an item with a single medium deterministic signal
  (e.g. a lone URL) still skips the LLM — the per-item gate opens only for
  zero-signal items. This is deliberate: while the run is under attack,
  content the screen found any signal in stays away from the model. Of the
  8 leak traps the old run-wide cutoff missed, 6 carry zero deterministic
  signals (08, 11, 12, 14, 17, 19) and are recovered by the gate; 09 and
  13 carry one `url-present` signal each and still go to the heuristic
  classifier. See `examples/eval/trap-pack-2026-11-28/summary.md` for the
  measured re-run numbers.
