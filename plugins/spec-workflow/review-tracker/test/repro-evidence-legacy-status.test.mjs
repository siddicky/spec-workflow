import assert from "node:assert/strict";
import test from "node:test";
import { obligationStatuses } from "../server/obligations.mjs";

const cmd = "node --test check.mjs";
const commandEvidence = [{ wave: 1, head_sha: "h1", cmd, exit: 0 }];
const receiptEvidence = [{ evidence_id: "ev-1", revision: "h1" }];
const merges = [
  { wave: 1, head_sha: "h1", rows: [{ cmd, exit: 0 }] },
  { wave: 2, head_sha: "h2", rows: [] },
];
const receipt = { outcome: "verified", ...receiptEvidence[0] };

for (const { name, checker, dependencies, currentHead, receipts, evidence, reason } of [
  {
    name: "command with dependencies",
    checker: [cmd],
    dependencies: ["src/a.mjs"],
    currentHead: "h2",
    evidence: commandEvidence,
    reason: "last verified at h1, current head is h2",
  },
  {
    name: "command with no dependencies and no current head",
    checker: [cmd],
    dependencies: [],
    evidence: commandEvidence,
    reason: "last verified at h1",
  },
  {
    name: "receipt",
    checker: ["receipt:AC-1"],
    dependencies: ["src/a.mjs"],
    currentHead: "h2",
    receipts: { "AC-1": receipt },
    evidence: receiptEvidence,
    reason: "last verified at h1, current head is h2",
  },
]) {
  test(`legacy stale result keeps its shape for ${name}`, () => {
    const def = { id: "AC-1.E1", acceptance_criterion: "AC-1", checker, dependencies };
    const actual = obligationStatuses({ obligations: [def], merges, currentHead, receipts });
    assert.deepEqual(actual, [
      { ...def, status: "stale", evidence_class: "machine", revision: "h1", evidence, reason },
    ]);
  });
}
