import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { driftReport } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("a covered writer stays covered with a repository-relative ./ path", () => {
  const repo = process.cwd();
  const synced = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const file = "plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/broken-clean.rc";
  const coverage = {
    schema_version: 1,
    repos: { repo: { synced } },
    items: [{ repo: "repo", path: "./" + file, symbol: "fixture", definition: "^0$", lines: [1, 1] }],
    writers: [{ repo: "repo", pattern: "^0$" }],
  };

  const result = driftReport(coverage, { repo });
  assert.equal(result.reason, undefined);
  assert.equal(result.lines.includes("new writer " + file + ":1"), false);
});
