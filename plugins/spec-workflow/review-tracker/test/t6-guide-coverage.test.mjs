import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the requested guides name all five Step 6 suites", () => {
  const suites = [
    "effect-surface",
    "no-test-run-multi-runner",
    "edge-fakes-and-health",
    "reachability",
    "build-effect-surface",
  ];
  const guides = [
    "plugins/spec-workflow/review-tracker/README.md",
    "docs/how-it-works.md",
    "docs/development.md",
  ];
  const missing = guides.flatMap((guide) => {
    const content = readFileSync(guide, "utf8");
    return suites
      .filter((suite) => !content.includes(`${suite}.test.mjs`))
      .map((suite) => `${guide} is missing ${suite}.test.mjs`);
  });
  assert.deepEqual(missing, []);
});
