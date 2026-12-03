import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { coverageState } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

const repo = process.cwd();
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
const synced = git("rev-parse", "HEAD").trim();
const path = "plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/broken-clean.rc";
const item = { repo: "repo", path, symbol: "f", definition: "^0$", lines: [1, 1] };
const state = (overrides) => coverageState({
  schema_version: 1,
  repos: { repo: { synced } },
  items: [{ ...item, ...overrides }],
}, { repo }, { head: { repo: synced } });

test("explicit coverage ranges must end within the committed file", async (t) => {
  assert.equal(git("show", `${synced}:${path}`), "0\n");
  assert.equal(state({}).items[0].drift, null);

  await t.test("synced range", () => {
    assert.match(state({ lines: [1, 2] }).reason ?? "", /Coverage\.json item f:/);
  });

  await t.test("restated HEAD range", () => {
    assert.match(state({ head_lines: [1, 2] }).reason ?? "", /Coverage\.json item f:/);
  });
});
