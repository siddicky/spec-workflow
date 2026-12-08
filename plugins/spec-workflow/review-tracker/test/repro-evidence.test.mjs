import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRun, creditProblem, cmdProblem, evidenceDigest } from "../server/repro-evidence.mjs";
import { resolveReproContainer } from "../server/repro-container.mjs";

const PASS = "TAP version 13\nok 1 - value\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const FAIL = "TAP version 13\nnot ok 1 - value\n1..1\n# tests 1\n# pass 0\n# fail 1\n";
const cmd = "node --test tests/a.test.mjs";
const run = (phase, exit, text, extra) => classifyRun({ phase, exit, text, cmd, ...extra });
test("P-5.1 a reported assertion failure confirms on validation and fails on fix and merge", () => {
  assert.equal(run("validate", 1, FAIL).class, "confirmed");
  assert.equal(run("fix", 1, FAIL).class, "failed");
  assert.equal(run("merge", 1, FAIL).class, "failed");
});
test("P-5.2 a real pass refutes on validation and passes on fix and merge", () => {
  assert.equal(run("validate", 0, PASS).class, "refuted");
  assert.equal(run("fix", 0, PASS).class, "passed");
  assert.equal(run("merge", 0, PASS).class, "passed");
});
test("P-5.3 zero and skipped-only test runs earn no credit", () => {
  assert.equal(run("fix", 0, "TAP version 13\n1..0\n# tests 0\n").class, "unresolved");
  assert.equal(run("merge", 0, "TAP version 13\nok 1 - value # SKIP\n1..1\n# tests 1\n# pass 0\n# skipped 1\n").class, "unresolved");
});
test("P-5.4 infrastructure failure and contradictory summaries earn no credit", () => {
  assert.equal(run("fix", 0, PASS + "\nError: Cannot find module 'dep'\n  code: 'MODULE_NOT_FOUND'\n").class, "unresolved");
  assert.equal(run("fix", 0, FAIL).class, "unresolved");
  assert.equal(run("validate", 1, PASS).class, "unresolved");
});
test("P-5.5 timeouts, signals, and refused invocations are unresolved", () => {
  assert.equal(run("fix", 0, PASS, { timedOut: true }).class, "unresolved");
  for (const exit of [null, 126, 127, 137]) assert.equal(run("fix", exit, PASS).class, "unresolved");
});
test("P-5.6 only the explicitly named oracle file may accompany the runner", () => {
  const rules = { exists: (file) => file === "fixture.json", isTest: (file) => file.endsWith(".test.mjs") };
  assert.equal(cmdProblem(cmd, "tests/a.test.mjs", rules), null);
  assert.ok(cmdProblem(cmd + " tests/extra.test.mjs", "tests/a.test.mjs", rules));
  assert.ok(cmdProblem(cmd + " fixture.json", "tests/a.test.mjs", rules));
  assert.ok(cmdProblem("node --test tests", "tests/a.test.mjs", rules));
});
test("P-5.7 receipt bytes and revision, environment and attempt must match", () => {
  const expect = { claim: "repro:T-1/R-1", oracle_path: "tests/a.test.mjs", oracle_sha256: "oracle", heads: { ".": "sha-a" }, attempt: { iter: 2 }, phase: "fix", environment_sha256: "environment-a", pass: true };
  const receipt = { evidence_id: "E-test", claim: expect.claim, source: { heads: expect.heads }, environment_sha256: expect.environment_sha256, outcome: "verified",
    repro: { task: "T-1", id: "R-1", phase: "fix", class: "passed", executed: 1, attempt: expect.attempt, oracle_path: expect.oracle_path, oracle_sha256: expect.oracle_sha256 } };
  const receiptBytes = Buffer.from(JSON.stringify(receipt));
  const record = { evidence_id: receipt.evidence_id, receipt_sha256: evidenceDigest(receiptBytes), class: "passed" };
  assert.equal(creditProblem({ record, receiptBytes, expect }), null);
  assert.match(creditProblem({ record, receiptBytes: Buffer.concat([receiptBytes, Buffer.from(" ")]), expect }), /hash/);
  for (const change of [{ heads: { ".": "sha-b" } }, { environment_sha256: "environment-b" }, { attempt: { iter: 3 } }])
    assert.match(creditProblem({ record, receiptBytes, expect: { ...expect, ...change } }), /mismatch/);
});
test("P-5.8 service ambiguity stays container-only and legacy runs stay off", () => {
  const input = { rules2: true, workspace: false, handoff: true, services: ["a", "b"] };
  assert.equal(resolveReproContainer(input).on, true);
  assert.equal(resolveReproContainer(input).service, null);
  assert.equal(resolveReproContainer({ ...input, checks: { "AC-1": { service: "a" } } }).service, "a");
  assert.equal(resolveReproContainer({ ...input, workspace: true }).on, false);
  assert.throws(() => resolveReproContainer({ ...input, requested: "other" }), /listed service/);
});
