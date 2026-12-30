import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { failedOnReview, whyNotFixed } from "../server/repro-evidence.mjs";
import { vitestReportFlags } from "../server/vitest-reporter.mjs";

test("Vitest distinguishes identically titled cases in different suites", async (t) => {
  let dir;
  t.after(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "stored-suite-"));
  const file = path.join(dir, "value.test.mjs");
  const { files, report } = vitestReportFlags("vitest run value.test.mjs", dir);
  const { default: Reporter } = await import(`data:text/javascript,${encodeURIComponent(files[0].source)}`);
  const run = (suites) => {
    const tasks = suites.map(([name, state]) => ({
      type: "suite", name,
      tasks: [{ type: "test", name: "works", result: { state } }],
    }));
    new Reporter().onFinished([{ filepath: file, type: "suite", tasks }]);
    return { file, text: "", vitestReport: fs.readFileSync(report, "utf8") };
  };

  await t.test("keeps a failure when another suite uses the same title", () => {
    const review = failedOnReview(run([["creation", "fail"], ["update", "pass"]]));
    assert.equal(review.not_kept, undefined);
    assert.equal(review.failed_tests.length, 1);
    assert.equal(whyNotFixed(run([["creation", "pass"], ["update", "pass"]]), review.failed_tests), null);
  });

  await t.test("refuses a passing case from a different suite", () => {
    const review = failedOnReview(run([["creation", "fail"]]));
    const fix = run([["update", "pass"]]);
    assert.notEqual(whyNotFixed(fix, review.failed_tests), null);
  });
});
