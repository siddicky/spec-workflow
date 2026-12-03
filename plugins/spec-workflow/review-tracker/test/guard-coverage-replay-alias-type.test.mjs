import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import {
  coverageState,
  driftReport,
} from "../../skills/spec-guard/scripts/guard-maintain.mjs";

const repo = process.cwd();
const synced = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: repo,
  encoding: "utf8",
}).trim();

const coverage = {
  schema_version: 1,
  repos: { repo: { synced } },
  items: [{
    repo: "repo",
    path: "plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/broken-clean.rc",
    symbol: "fixture",
    definition: "^0$",
    lines: [1, 1],
  }],
};

for (const check of [coverageState, driftReport]) {
  test(`${check.name} returns a reason for an invalid replay repository alias`, () => {
    assert.equal(check(coverage, { repo }).reason, undefined);
    const invalid = {
      ...coverage,
      replay: { repo: { toString: null }, argv: ["true"] },
    };
    assert.match(check(invalid, { repo }).reason, /^Coverage\.json /);
  });
}
