import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { classifyRun, creditProblem, cmdProblem, evidenceDigest, RECEIPT_TOP_KEYS, RECEIPT_REPRO_KEYS } from "../server/repro-evidence.mjs";

// A Node run is classified from the machine-readable report the harness asks Node for (nodeReportFlags), so each fixture
// is passed as that report, in the reporter's format (an entry's YAML block carries Node's own failure metadata).
const PASS = "TAP version 13\n# Subtest: value\nok 1 - value\n  ---\n  duration_ms: 0.5\n  type: 'test'\n  ...\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const FAIL = "TAP version 13\n# Subtest: value\nnot ok 1 - value\n  ---\n  duration_ms: 0.5\n  type: 'test'\n  failureType: 'testCodeFailure'\n  error: 'Expected values to be strictly equal'\n  code: 'ERR_ASSERTION'\n  ...\n1..1\n# tests 1\n# pass 0\n# fail 1\n";
const cmd = "node --test tests/a.test.mjs";
const run = (phase, exit, text, extra) => classifyRun({ phase, exit, text, report: text, cmd, ...extra });

test("P-5.1 interrupted, empty, skipped, refused, missing-module and unrecognized runs are unresolved", () => {
  assert.equal(run("fix", 0, PASS, { timedOut: true }).class, "unresolved");
  for (const exit of [null, 126, 127, 137]) assert.equal(run("fix", exit, PASS).class, "unresolved");
  for (const [exit, text] of [[0, "TAP version 13\n1..0\n# tests 0\n"], [0, "0 passing"], [0, "TAP version 13\nok 1 - value # SKIP\n1..1\n# tests 1\n# pass 0\n# skipped 1\n"],
    [1, "command not found"], [1, ""], [0, PASS + "\nError: Cannot find module 'dep'\n  code: 'MODULE_NOT_FOUND'\n"]])
    assert.equal(run("fix", exit, text).class, "unresolved", text);
});

test("P-5.2 validation requires an executed assertion with consistent conclusions", () => {
  assert.equal(run("validate", 1, FAIL).class, "confirmed");
  assert.equal(run("validate", 0, PASS).class, "refuted");
  assert.equal(run("validate", 1, "not ok 1 - r\n# tests 1").class, "unresolved");
});

test("P-5.3 fix and merge outcomes agree with the runner report", () => {
  for (const phase of ["fix", "merge"]) {
    assert.equal(run(phase, 0, PASS).class, "passed");
    assert.equal(run(phase, 1, FAIL).class, "failed");
    assert.equal(run(phase, 1, PASS).class, "unresolved");
    assert.equal(run(phase, 0, FAIL).class, "unresolved");
  }
});

function fixture() {
  const expect = { claim: "repro:T-1/R-1", oracle_path: "tests/a.test.mjs", oracle_sha256: "oracle", heads: { ".": "sha-a" },
    attempt: { iter: 2, attempt_id: "attempt-a" }, phase: "fix", environment_sha256: "environment-a", pass: true };
  const receipt = { evidence_id: "E-test", claim: expect.claim, source: { heads: expect.heads }, environment_sha256: expect.environment_sha256, outcome: "verified",
    repro: { task: "T-1", id: "R-1", phase: "fix", class: "passed", executed: 1, attempt: expect.attempt,
      oracle_path: expect.oracle_path, oracle_sha256: expect.oracle_sha256 } };
  const args = (value = receipt) => {
    const receiptBytes = Buffer.from(JSON.stringify(value));
    return { record: { evidence_id: receipt.evidence_id, receipt_sha256: evidenceDigest(receiptBytes), class: value.repro?.class }, receiptBytes, expect };
  };
  return { receipt, expect, args };
}

test("P-5.4 a passing tracker receipt is the sole source of passing credit", () => {
  const { receipt, args } = fixture();
  const initial = args();
  assert.equal(creditProblem(initial), null);
  assert.match(creditProblem({ ...initial, record: null }), /missing/);
  assert.match(creditProblem({ ...initial, receiptBytes: null }), /missing/);
  assert.match(creditProblem({ ...initial, receiptBytes: Buffer.concat([initial.receiptBytes, Buffer.from(" ")]) }), /hash/);
  assert.ok(creditProblem(args({ ...receipt, repro: { ...receipt.repro, class: "failed" } })));
  assert.ok(creditProblem(args({ ...receipt, outcome: "blocked" })));
});

test("P-5.5 claim, oracle, revision, environment, attempt and phase are independently bound", () => {
  const { expect, args } = fixture();
  for (const change of [{ heads: { ".": "sha-b" } }, { environment_sha256: "environment-b" }, { attempt: { iter: 3 } },
    { phase: "validate" }, { claim: "repro:T-2/R-1" }, { oracle_sha256: "different" }])
    assert.match(creditProblem({ ...args(), expect: { ...expect, ...change } }), /mismatch/);
});

test("P-5.6 missing receipt keys cannot earn credit even with a matching artifact hash", () => {
  const { receipt, args } = fixture();
  for (const key of RECEIPT_TOP_KEYS) {
    const edited = { ...receipt };
    delete edited[key];
    assert.ok(creditProblem(args(edited)), key);
  }
  for (const key of RECEIPT_REPRO_KEYS) {
    const edited = { ...receipt, repro: { ...receipt.repro } };
    delete edited.repro[key];
    assert.ok(creditProblem(args(edited)), key);
  }
  assert.ok(creditProblem(args({ ...receipt, source: {} })));
  assert.ok(creditProblem(args({ ...receipt, repro: { ...receipt.repro, attempt: { iter: 2 } } })));
  const validate = { ...receipt, repro: { ...receipt.repro, phase: "validate", attempt: { lane: "L-1" } } };
  assert.ok(creditProblem({ ...args(validate), expect: { ...args().expect, phase: "validate", pass: false, attempt: { lane: "L-1", attest_id: "current" } } }));
});

test("P-5.7 only the named oracle file may accompany the runner", () => {
  const rules = { exists: (file) => file === "fixture.json", isTest: (file) => file.endsWith(".test.mjs") };
  assert.equal(cmdProblem(cmd, "tests/a.test.mjs", rules), null);
  assert.equal(cmdProblem("node --test ./tests/a.test.mjs", "tests/a.test.mjs", rules), null);
  assert.ok(cmdProblem(cmd + " tests/extra.test.mjs", "tests/a.test.mjs", rules));
  assert.ok(cmdProblem(cmd + " fixture.json", "tests/a.test.mjs", rules));
  assert.ok(cmdProblem("node --test tests", "tests/a.test.mjs", rules));
});

test("P-5.8 every S05 acceptance pin is named by exactly one leaf test", () => {
  const plan = fs.readFileSync(new URL("../../../../.claude/specs/s05-evidence-runner.plan.md", import.meta.url), "utf8");
  const declarations = [...plan.matchAll(/--pins (P-[\d.,P-]+) ([^\x60\n]+)/g)];
  assert.equal(declarations.length, 11);
  for (const [, pins, files] of declarations) {
    const text = files.trim().split(/\s+/).map((file) => fs.readFileSync(new URL(`../../../../${file}`, import.meta.url), "utf8")).join("\n");
    assert.doesNotMatch(text, /\b(?:describe|suite)\(["'`]P-\d/);
    for (const pin of pins.split(","))
      assert.equal([...text.matchAll(new RegExp(`\\btest\\(["'\`]${pin.replace(".", "\\.")} `, "g"))].length, 1, pin);
  }
});
