import assert from "node:assert/strict";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";
import { obligationStatuses } from "../server/obligations.mjs";

const ac = "AC-4";
const cmd = "node test/oracle/price.oracle.mjs";
const second = "node test/oracle/boundary.oracle.mjs";
const digest = "d1";

const oracleRow = (command, head) => ({
  ac,
  cmd: command,
  exit: 0,
  acceptance_valid: true,
  oracle: {
    ac, head, oracle_digest: digest, pass: true,
    cases: 200, seed: "42", corpus_files: 2, corpus_replayed: 2,
  },
});

const statusOf = (checker, merges) => obligationStatuses({
  obligations: [{
    id: "AC-4.E1",
    acceptance_criterion: ac,
    verify: "machine",
    oracle: ac,
    checker,
    dependency_set: ["src/price.mjs"],
  }],
  oracles: { [ac]: { frozen: true, digest, cmd } },
  currentHead: "h2",
  merges,
})[0];

test("a shared command keeps its independent oracle evidence", async (t) => {
  for (const ordinary of [{ cmd, exit: 0 }, { cmd, ac: "AC-1", exit: 0 }]) {
    await t.test(ordinary.ac ?? "repo-wide Verification", () => {
      const status = statusOf([cmd], [{
        wave: 2, head_sha: "h2", rows: [ordinary, oracleRow(cmd, "h2")],
      }]);
      assert.equal(status.status, "satisfied", status.reason);
      assert.equal(status.evidence_method, "property_tested");
    });
  }

  await t.test("ordinary rerun cannot refresh the secondary oracle check", () => {
    const check = { cmd: second, check_kind: "static_assertion" };
    const ordinary = {
      ...check,
      ...checkResult(check, { exit: 0 }, {
        output: "REFERENCE AC-4: cases=5 seed=42 corpus=2\nREFERENCE AC-4: holds\n",
      }),
    };
    const status = statusOf([cmd, second], [
      {
        wave: 1, head_sha: "h1", final: true, changed_paths: [],
        rows: [oracleRow(cmd, "h1"), oracleRow(second, "h1")],
      },
      {
        wave: 2, head_sha: "h2", final: true, changed_paths: ["README.md"],
        rows: [oracleRow(cmd, "h2"), ordinary],
      },
    ]);
    assert.equal(status.status, "stale", JSON.stringify(status));
    assert.equal(Object.hasOwn(status, "evidence_method"), false);
  });
});
