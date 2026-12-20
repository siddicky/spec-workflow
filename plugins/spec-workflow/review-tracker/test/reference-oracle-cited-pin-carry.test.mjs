import assert from "node:assert/strict";
import { test } from "node:test";
import { obligationStatuses } from "../server/obligations.mjs";

test("the cited pin keeps dependency carry when the oracle runs at the new head", () => {
  const ac = "AC-4";
  const cmd = "node test/oracle/price.oracle.mjs";
  const pin = "node --test test/pin.test.mjs";
  const head = "h2";
  const digest = "d1";
  const [status] = obligationStatuses({
    obligations: [{
      id: "AC-4.E1", acceptance_criterion: ac, verify: "machine",
      oracle: ac, checker: [cmd, pin], dependency_set: ["src/price.mjs"],
    }],
    currentHead: head,
    oracles: { [ac]: { frozen: true, digest, cmd } },
    merges: [
      {
        wave: 1, head_sha: "h1", changed_paths: [],
        rows: [{ ac: "AC-1", cmd: pin, exit: 0 }],
      },
      {
        wave: 2, head_sha: head, changed_paths: ["README.md"],
        rows: [{
          ac, cmd, exit: 0, acceptance_valid: true,
          oracle: {
            ac, head, oracle_digest: digest, pass: true,
            cases: 200, seed: "42", corpus_files: 2, corpus_replayed: 2,
          },
        }],
      },
    ],
  });

  assert.equal(status.status, "satisfied", status.reason);
  assert.equal(status.revision, head);
  assert.equal(status.evidence_method, "property_tested");
  assert.equal(Object.hasOwn(status, "carried"), false);
});
