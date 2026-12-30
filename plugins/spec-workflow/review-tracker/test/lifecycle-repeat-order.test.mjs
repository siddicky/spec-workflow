import { test } from "node:test";
import assert from "node:assert/strict";
import { reportLines } from "../server/test-lifecycle.mjs";

test("the first merge baseline repeats an identical earlier lane base check", () => {
  const check = {
    cmd: "npm test",
    files: { tree: "tree", loose: "loose" },
    environment: { fingerprint: "env" },
  };
  const report = reportLines({
    test_lifecycle: true,
    lanes: [{
      wave: 1,
      base_checks: [{ ...check, run: "lane-base", duration_ms: 4000 }],
    }],
    waves: [{ n: 1 }],
    verification_baseline: {
      checks: [{ ...check, run: "verification-baseline", duration_ms: 6000 }],
    },
  });

  assert.deepEqual(
    report.filter((line) => /^\| (?:base|baseline) \|/.test(line)),
    ["| base | 1 | 4 s | 0 | 0 s |", "| baseline | 1 | 6 s | 1 | 6 s |"],
  );
});
