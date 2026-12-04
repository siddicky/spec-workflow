import assert from "node:assert/strict";
import { test } from "node:test";
import { renderSection } from "../../skills/spec-guard/scripts/guard-record.mjs";

const attempt = (outcome, coverage) => ({ slug: "demo", attempt: "20261101T000000Z-001", outcome, reason: "r", coverage });
const checker = (a) => /^  - model checker: (.*)$/m.exec(renderSection("KI-1", [a]))[1];
const drifted = { items: [{ repo: "r", path: "a.js", symbol: "f", drift: "changed" }], report: ["changed f a.js:3"], new_writers: [] };

test("a blocked attempt whose coverage has a drifted item keeps blocked", () => {
  assert.equal(checker(attempt("blocked", drifted)), "blocked");
});
test("a failed attempt whose coverage has a drifted item keeps violated", () => {
  assert.equal(checker(attempt("failed", drifted)), "violated");
});
test("a stale attempt stays stale", () => {
  assert.equal(checker(attempt("stale", drifted)), "stale");
});
test("a pass with a non-empty report only is not model checked", () => {
  assert.equal(checker(attempt("pass", { items: [], report: ["x"], new_writers: [] })), "stale");
});
test("a pass with a new writer only is not model checked", () => {
  assert.equal(checker(attempt("pass", { items: [], report: [], new_writers: [{ repo: "r", path: "b.js", line: 1 }] })), "stale");
});
test("a pass with clean coverage is model checked", () => {
  assert.equal(checker(attempt("pass", { items: [{ repo: "r", path: "a.js", symbol: "f", drift: null }], report: [], new_writers: [] })), "model checked");
});
test("a pass with null coverage declares none", () => {
  assert.equal(checker(attempt("pass", null)), "model checked (coverage: none declared; drift not detected)");
});
test("malformed coverage fields do not throw", () => {
  assert.equal(checker(attempt("pass", { items: "x", report: null, new_writers: 3 })), "model checked");
});
