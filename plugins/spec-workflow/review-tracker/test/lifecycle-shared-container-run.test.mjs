import { test } from "node:test";
import assert from "node:assert/strict";
import { containerRuns, reportLines } from "../server/test-lifecycle.mjs";

test("two claims served by the same Playwright process count once at its wall time", () => {
  const receipts = [["a.spec.ts", 300], ["b.spec.ts", 500]].map(
    ([file, duration_ms], index) => ({
      evidence_id: `E-${index}`,
      finished_at: `2026-12-30T06:00:0${index}Z`,
      stage: "merge",
      service: "web",
      argv: ["npx", "playwright", "test", file],
      files: { source: "source" },
      environment_sha256: "env",
      duration_ms,
      file_proofs: [{
        file,
        runner: "playwright",
        outcome: "verified",
        batch_execution_id: "E-batch",
        batched: true,
        duration_ms,
        wall_ms: 1000,
      }],
    }),
  );
  const report = reportLines({
    test_lifecycle: true,
    container_runs: containerRuns(receipts),
  });

  assert.equal(
    report.find((line) => line.startsWith("| merge |")),
    "| merge | 1 | 1 s | 0 | 0 s |",
  );
});
