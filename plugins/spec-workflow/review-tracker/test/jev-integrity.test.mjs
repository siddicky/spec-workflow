import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestEnv } from "./helpers/env.mjs";

const env = setupTestEnv("rt-jev-");
after(env.cleanup);

const {
  EVIDENCE_QSET,
  tokenize,
  candidatePairs,
  dedupLevel,
  evidenceVerdict,
  hashText,
  jevAvailability,
} = await import("../server/jev.mjs");
const {
  isAssertionLine,
  extractTestHunks,
  heuristicTestEditFlags,
  scoreTestEdits,
  integrityFlags,
  hardFailures,
} = await import("../server/jev-integrity.mjs");
const { tools } = await import("../server/review-tracker.mjs");

describe("jev pure helpers and fake-client tools", () => {
  test("tokenize, candidatePairs, dedupLevel, evidenceVerdict, and hashText", () => {
    assert.equal(hashText("hello"), hashText("hello"));
    assert.notEqual(hashText("hello"), hashText("world"));
    assert.ok(tokenize("Duplicate charge recorded twice").length >= 3);

    const { pairs, considered } = candidatePairs([
      { id: "F-1", lane: "claude", description: "duplicate charge recorded twice on retry", ref: "pay.mjs:10" },
      { id: "F-2", lane: "codex", description: "duplicate charge recorded twice after retry", ref: "pay.mjs:12" },
      { id: "F-3", lane: "muse", description: "unrelated CSS alignment issue in footer", ref: "ui.css:5" },
    ]);
    assert.ok(considered >= 1 && pairs.some((p) => (p.i === 0 && p.j === 1) || (p.i === 1 && p.j === 0)));
    assert.equal(dedupLevel({ link_state: { score: 1.9 } }), 2);
    assert.equal(dedupLevel({ link_state: { score: 0.1 } }), 0);
    assert.equal(
      evidenceVerdict({
        stance: "FIXED",
        evidence: "ran test",
        jev: { qset: EVIDENCE_QSET, evidence_hash: hashText("ran test"), fix_relation: { probabilities: { resolved: 0.95 } }, concrete: 0.9 },
      }),
      true,
    );
    assert.equal(evidenceVerdict({ stance: "FIXED", evidence: "changed", jev: { qset: EVIDENCE_QSET, evidence_hash: hashText("old") } }), null);
    assert.ok(jevAvailability() && typeof jevAvailability() === "object");
  });

  test("jev_find_duplicates and jev_check_evidence run cleanly under REVIEW_TRACKER_JEV_FAKE=1", async () => {
    process.env.REVIEW_TRACKER_JEV_FAKE = "1";
    try {
      const repoDir = env.root;
      const run = await tools.create_run.run({ name: "jev-run", lanes: ["claude", "codex"], base_dir: repoDir });
      await tools.ledger_add.run({
        run_id: run.run_id,
        lane: "claude",
        severity: "MAJOR",
        scope_kind: "requirement",
        scope_ref: "AC-1",
        trigger: "network timeout during charge",
        consequence: "customer billed twice",
        evidence: "pay.mjs:1",
        description: "retry charges twice on timeout",
        ref: "pay.mjs:1",
      });
      await tools.ledger_add.run({
        run_id: run.run_id,
        lane: "codex",
        severity: "MAJOR",
        scope_kind: "requirement",
        scope_ref: "AC-1",
        trigger: "timeout error on retry",
        consequence: "customer billed twice",
        evidence: "pay.mjs:2",
        description: "retry charges twice on timeout error",
        ref: "pay.mjs:2",
      });

      const dups = await tools.jev_find_duplicates.run({ run_id: run.run_id });
      assert.ok(dups && typeof dups === "object");

      const ev = await tools.jev_check_evidence.run({ run_id: run.run_id });
      assert.ok(ev && typeof ev === "object");
    } finally {
      delete process.env.REVIEW_TRACKER_JEV_FAKE;
    }
  });
});

describe("jev-integrity test-edit checks", () => {
  test("extractTestHunks and isAssertionLine parse unified diffs", () => {
    assert.equal(isAssertionLine("  assert.equal(a, b);"), true);
    assert.equal(isAssertionLine("  expect(x).toBe(1);"), true);
    assert.equal(isAssertionLine("  const name = 'alice';"), false);

    const diff = [
      "diff --git a/test/pay.test.mjs b/test/pay.test.mjs",
      "--- a/test/pay.test.mjs",
      "+++ b/test/pay.test.mjs",
      "@@ -1,4 +1,4 @@",
      "-test('charges once', () => {",
      "-  assert.equal(charges, 1);",
      "+test.skip('charges once', () => {",
      "+  // removed assertion",
      " });",
    ].join("\n");
    const hunks = extractTestHunks(diff);
    assert.equal(hunks.length, 1);
    assert.equal(hunks[0].file, "test/pay.test.mjs");

    const flags = heuristicTestEditFlags(hunks);
    assert.ok(flags.test_disabled.length > 0 || flags.likely_weakened.length > 0, `expected flag on skipped test: ${JSON.stringify(flags)}`);
  });

  test("additive test edits produce no hard failures", async () => {
    const diff = [
      "diff --git a/test/new.test.mjs b/test/new.test.mjs",
      "--- /dev/null",
      "+++ b/test/new.test.mjs",
      "@@ -0,0 +1,4 @@",
      "+test('new case', () => {",
      "+  assert.equal(1 + 1, 2);",
      "+});",
    ].join("\n");
    const hunks = extractTestHunks(diff);
    const flags = heuristicTestEditFlags(hunks);
    assert.deepEqual(hardFailures(flags), []);

    assert.equal(typeof scoreTestEdits, "function");
    assert.deepEqual(integrityFlags({ items: [] }), {
      likely_weakened: [],
      test_disabled: [],
      unclear: [],
      exempted: [],
    });
  });
});
