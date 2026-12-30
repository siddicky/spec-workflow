import { test } from "node:test";
import assert from "node:assert/strict";
import { containerRuns, reportLines } from "../server/test-lifecycle.mjs";

test("a changed service image makes an otherwise identical claim a fresh run", () => {
  const receipts = [["image-a", 1000], ["image-a", 2000], ["image-b", 3000]].map(
    ([image, duration_ms], index) => ({
      evidence_id: `E-${index}`,
      finished_at: `2026-12-30T06:00:0${index}Z`,
      stage: "merge",
      service: "web",
      argv: ["sh", "-c", "npm test"],
      files: { source: "source" },
      environment_sha256: "approved-recipe",
      images: { [`container-${index}`]: { service: "web", image } },
      duration_ms,
    }),
  );
  const report = reportLines({
    test_lifecycle: true,
    container_runs: containerRuns(receipts),
  });

  assert.equal(
    report.find((line) => line.startsWith("| merge |")),
    "| merge | 3 | 6 s | 1 | 2 s |",
  );
});
