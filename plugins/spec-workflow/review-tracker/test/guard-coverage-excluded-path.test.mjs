import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import {
  coverageState,
  driftReport,
} from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("a writer exclusion for a nonexistent committed file makes coverage stale", () => {
  const repo = process.cwd();
  const synced = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const fixture = "plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/broken-clean.rc";
  const coverage = {
    schema_version: 1,
    repos: { repo: { synced } },
    items: [{ repo: "repo", path: fixture, symbol: "fixture", definition: "^0$", lines: [1, 1] }],
    writers: [{ repo: "repo", pattern: "^writeState[(][)]$" }],
  };
  assert.equal(driftReport(coverage, { repo }).findings, 0);
  coverage.excluded_writers = [{
    repo: "repo",
    path: "missing/guard-coverage-writer.js",
    text: "writeState()",
    reason: "intentional writer",
  }];
  const results = [coverageState(coverage, { repo }), driftReport(coverage, { repo })];
  assert.deepEqual(results.map(({ reason }) => typeof reason), ["string", "string"]);
});
