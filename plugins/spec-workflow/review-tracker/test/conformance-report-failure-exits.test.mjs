import assert from "node:assert/strict";
import { test } from "node:test";
import { basePart } from "../../skills/spec-guard/scripts/conformance/report.mjs";

test("a failure report emits recorder exits in the E4 format", async (t) => {
  for (const exit of ["teardown@2", "signal SIGTERM after 1 ops"]) {
    await t.test(exit, () => {
      const report = basePart({
        fixture: { traces: [{ id: "N-001" }], edges: [{ action: "TakeLock" }] },
        recorderSha256: "c851a3b62f91271f6bff45c5d4ee0d90a24ad20a890ccc2563d167e6daab17be",
        records: [{
          id: "N-001", result: "discrepancy", truncated: true, steps: 2, steps_run: 1,
          ledger: [{ edge: 0 }], exits: [exit], end_state: { lock: "r1" },
          discrepancies: [{
            step: 2, action: "WriteAheadSection", params: { r: "r1" },
            expected: "renameSync demo.guards.md", observed: "early exit", fields: ["exit"],
          }],
        }],
      });
      assert.equal(report.base.traces[0].exits.length, 1);
      assert.match(report.base.traces[0].exits[0], /^(crash@\d+|rc \d+ after \d+ ops)$/);
    });
  }
});
