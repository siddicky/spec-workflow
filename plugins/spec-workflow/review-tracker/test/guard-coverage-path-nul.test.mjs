import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { coverageState } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("an impossible item path returns a coverage validation reason", () => {
  const repo = process.cwd();
  const synced = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const file = "plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/broken-clean.rc";
  const coverage = {
    schema_version: 1,
    repos: { repo: { synced } },
    items: [{ repo: "repo", path: file + "\0suffix", symbol: "fixture", definition: "^0$", lines: [1, 1] }],
  };

  const result = coverageState(coverage, { repo });
  assert.match(result.reason ?? "", /^Coverage\.json item /);
});
