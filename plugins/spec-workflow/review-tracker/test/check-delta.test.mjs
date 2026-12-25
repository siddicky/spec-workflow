import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";

const env = setupTestEnv("rt-delta-");
after(env.cleanup);

const {
  reportedTestFailure,
  vitestSummary,
  checkResult,
  ranTests,
  passedWithoutRunning,
  failureSignatures,
  signatureDelta,
  applyDelta,
  judgeDelta,
  classifyObservation,
  preflightDisposition,
} = await import("../bin/check-delta.mjs");
const { reproClaim, classifyRun, cmdProblem, creditProblem, evidenceDigest } = await import("../server/repro-evidence.mjs");
const { resolveReproContainer, expectFor, creditFor } = await import("../server/repro-container.mjs");

describe("reportedTestFailure, vitestSummary, and checkResult", () => {
  test("does not false-positive on passing titles containing 'failed' or zero-failure counts", () => {
    assert.equal(reportedTestFailure("ok 1 - P-4.3 failed startup\n1..1\n# pass 1\n# fail 0\n"), false);
    assert.equal(reportedTestFailure("Tests: 2 passed, failed: 0, skipped: 0\n"), false);
    assert.equal(reportedTestFailure("Test Files  2 passed (2)\nTests  12 passed (12)\n"), false);
  });

  test("detects real failures even next to clean summary lines", () => {
    const out = "ok 1 - fine\nTests  1 failed | 4 passed (5)\n";
    assert.equal(reportedTestFailure(out), true);
    assert.equal(reportedTestFailure("Tests: 2 failed: 0 skipped"), true);
  });

  test("vitestSummary counts Tests (passed + failed), never Test Files, and handles ANSI", () => {
    const clean = " Test Files  24 passed (24)\n      Tests  522 passed | 24 skipped (546)\n";
    const s = vitestSummary(clean);
    assert.ok(s);
    assert.equal(s.executed, 522);

    const allSkipped = "Test Files  1 passed (1)\nTests  3 skipped (3)\n";
    const res = checkResult(
      { ac: "AC-1", cmd: "npx vitest run a.test.ts" },
      { exit: 0, output: allSkipped },
      { output: allSkipped },
    );
    assert.equal(res.non_run, "zero executed tests");
  });

  test("rejects exit-0 zero-test TAP output", () => {
    const tap = "TAP version 13\nok 1 - empty.test.mjs\n1..0\n# tests 0\n# pass 0\n# fail 0\n";
    const res = checkResult(
      { ac: "AC-1", cmd: "node --test empty.test.mjs", require_ran: true },
      { exit: 0, output: tap },
      { output: tap },
    );
    assert.ok(res.non_run, `exit 0 with zero tests must be flagged as non-run: ${JSON.stringify(res)}`);
    assert.equal(ranTests("# tests 2\n# pass 2\n# fail 0\n"), true);
    assert.equal(typeof passedWithoutRunning, "function");
  });
});

describe("failure signatures, deltas, and preflight dispositions", () => {
  test("failureSignatures, signatureDelta, and applyDelta track regressions vs baseline", () => {
    const baseLog = path.join(env.root, "base.log");
    const curLog = path.join(env.root, "cur.log");
    fs.writeFileSync(baseLog, "FAIL test/a.test.mjs\nnot ok 1 - known failure\n");
    fs.writeFileSync(curLog, "FAIL test/a.test.mjs\nnot ok 1 - known failure\nnot ok 2 - new failure\n");

    const baseSigs = failureSignatures(baseLog);
    const curSigs = failureSignatures(curLog);
    assert.ok(baseSigs && curSigs);
    const delta = signatureDelta(baseSigs, curSigs);
    assert.ok(delta && typeof delta === "object");

    const applied = applyDelta(
      { cmd: "node --test", ac: "AC-1" },
      { exit: 1, delta_ok: true },
    );
    assert.equal(applied.delta_ok, true);
  });

  test("classifyObservation, judgeDelta, and preflightDisposition", () => {
    const obs = classifyObservation({ exit: 0, output: "# tests 1\n# pass 1\n# fail 0\n", cmd: "node --test a.test.mjs" });
    assert.ok(typeof obs === "string" || (obs && typeof obs === "object"));
    assert.equal(typeof preflightDisposition(obs), "string");
    assert.ok(judgeDelta(obs, obs) !== undefined);
  });
});

describe("repro-evidence and repro-container", () => {
  test("reproClaim, evidenceDigest, cmdProblem, and classifyRun", () => {
    assert.equal(reproClaim("T-1", "F-001"), "repro:T-1/F-001");
    assert.match(evidenceDigest(Buffer.from("abc")), /^[0-9a-f]{64}$/);
    assert.equal(cmdProblem("node --test test/repro.test.mjs", "test/repro.test.mjs", { isTest: (p) => p.endsWith(".test.mjs"), exists: () => false }), null);
    assert.ok(cmdProblem("echo hi", "test/repro.test.mjs", { isTest: (p) => p.endsWith(".test.mjs"), exists: () => false }) !== null);

    const ran = classifyRun({
      phase: "validate",
      cmd: "node --test test/repro.test.mjs",
      exit: 1,
      timedOut: false,
      killed: false,
      text: "not ok 1 - reproduces bug\n# tests 1\n# pass 0\n# fail 1\n",
      stderr: "",
      report: null,
    });
    assert.ok(ran && typeof ran === "object");
  });

  test("creditProblem rejects tampered receipt bytes", () => {
    const bytes = Buffer.from(JSON.stringify({ claim: "repro:T-1/F-001", head: "abc", outcome: "verified" }));
    const digest = evidenceDigest(bytes);
    const tampered = Buffer.from(JSON.stringify({ claim: "repro:T-1/F-001", head: "def", outcome: "verified" }));
    const bad = creditProblem({
      record: { sha256: digest, claim: "repro:T-1/F-001" },
      receiptBytes: tampered,
      expect: { claim: "repro:T-1/F-001", head: "abc" },
    });
    assert.ok(bad !== null, "tampered bytes must fail creditProblem");
  });

  test("resolveReproContainer, expectFor, and creditFor handle container config", () => {
    const resolved = resolveReproContainer({
      rules2: true,
      workspace: false,
      handoff: null,
      services: ["web"],
      checks: {},
      requested: undefined,
    });
    assert.ok(resolved !== undefined);
    const rep = { id: "F-001", file: "test/a.test.mjs", content_sha256: "0".repeat(64), cmd: "node --test test/a.test.mjs", container: { service: "web" }, runs: [] };
    const expect = expectFor({ rules: 2, environment: { repo: "h".repeat(64) } }, "T-1", rep, { heads: { repo: "head1" } }, "fix", 1, true);
    assert.equal(expect.claim, "repro:T-1/F-001");
    assert.ok(creditFor({ rules: 2, run_id: "i-test" }, rep, expect, { evidenceBytes: () => null }) !== null);
  });
});
