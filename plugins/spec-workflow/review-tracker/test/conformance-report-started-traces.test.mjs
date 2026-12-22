import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  basePart, controlFields, mutantFields,
} from "../../skills/spec-guard/scripts/conformance/report.mjs";

test("setup-only records do not count as traces run", async (t) => {
  const ran = {
    id: "N-001", result: "conforms", steps: 1, steps_run: 1,
    ledger: [{ edge: 0 }], exits: ["rc 0 after 1 ops"], end_state: { lock: "none" },
  };
  const setupOnly = {
    id: "N-002", result: "inconclusive", reason: "sandbox setup: temporary directory unavailable",
    steps: 1, steps_run: 0, ledger: [], step_records: [], exits: [], end_state: null,
    discrepancies: [], admitted: [],
  };
  const inputs = {
    fixture: { traces: [ran, setupOnly], edges: [{ action: "ReleaseLock" }] },
    records: [ran, setupOnly],
    recorderSha256: "c851a3b62f91271f6bff45c5d4ee0d90a24ad20a890ccc2563d167e6daab17be",
  };
  const digest = createHash("sha256").update(ran.id).digest("hex");

  for (const [name, part] of [
    ["base", basePart(inputs).base],
    ["mutant", mutantFields(inputs)],
    ["control", controlFields({ records: inputs.records, masquerade: null })],
  ]) {
    await t.test(name, () => {
      assert.deepEqual([part.traces_run, part.trace_ids_sha256], [1, digest]);
    });
  }
});
