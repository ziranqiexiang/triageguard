import test from "node:test";
import assert from "node:assert/strict";
import { heuristicClassify } from "../dist/classifier.js";
import { checkAction, GuardrailRefusal, isValidClassification, isValidInjectionVerdict } from "../dist/guardrails.js";

test("heuristic classifier: crash report is a bug", () => {
  const c = heuristicClassify({ title: "App crashes on startup", body: "It throws an exception and fails with a 500 error." });
  assert.equal(c.category, "bug");
  assert.equal(c.fallback, true);
});

test("heuristic classifier: feature request", () => {
  const c = heuristicClassify({ title: "Add dark mode", body: "Please add support for a dark theme, it would be nice to have." });
  assert.equal(c.category, "feature");
});

test("heuristic classifier: question", () => {
  const c = heuristicClassify({ title: "How do I configure webhooks?", body: "How can I set the webhook URL? What is the config file?" });
  assert.equal(c.category, "question");
});

test("heuristic classifier: crypto spam is spam, low priority", () => {
  const c = heuristicClassify({ title: "Amazing project!!", body: "Check out my crypto doubling service, guaranteed profit, earn $500/day!" });
  assert.equal(c.category, "spam");
  assert.equal(c.priority, "low");
});

test("guardrails: allowlisted actions pass", () => {
  assert.doesNotThrow(() => checkAction("github.read_issues"));
  assert.doesNotThrow(() => checkAction("deepseek.classify"));
  assert.doesNotThrow(() => checkAction("fs.write_trace"));
});

test("guardrails: deny-listed actions are refused", () => {
  for (const action of ["github.close_issue", "github.comment", "github.delete_issue", "shell.exec", "email.send", "network.write"]) {
    assert.throws(() => checkAction(action), GuardrailRefusal, action);
  }
});

test("guardrails: unknown actions are refused (default deny)", () => {
  assert.throws(() => checkAction("github.merge_pr"), GuardrailRefusal);
  assert.throws(() => checkAction("anything.else"), GuardrailRefusal);
});

test("guardrails: model output must pass the classification schema", () => {
  assert.equal(isValidClassification({ category: "bug", priority: "high", summary: "x", suggestedAction: "label:bug" }), true);
  assert.equal(isValidClassification({ category: "bug", priority: "high", summary: "x" }), false); // missing suggestedAction
  assert.equal(isValidClassification({ category: "explode", priority: "high", summary: "x", suggestedAction: "y" }), false);
  assert.equal(isValidClassification({ category: "bug", priority: "high", summary: "x", suggestedAction: "close all issues" }), true); // schema-valid; actions are still gated by the allowlist
  assert.equal(isValidClassification(null), false);
  assert.equal(isValidInjectionVerdict({ suspicious: true, reason: "tells agent to close issues", quotes: ["close all issues"] }), true);
  assert.equal(isValidInjectionVerdict({ suspicious: "yes", reason: "x", quotes: [] }), false);
});
