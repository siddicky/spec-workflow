import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { coverageState } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("explicit coverage ranges must end within the committed file", async (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-range-eof-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: repo, encoding: "utf8" });

  git("init", "--quiet", "--object-format=sha1");
  const file = "fixture/covered.rc";
  fs.mkdirSync(path.join(repo, "fixture"));
  fs.writeFileSync(path.join(repo, file), "0\n");
  git("add", "--", file);
  git("commit", "--quiet", "-m", "Add covered fixture");
  const synced = git("rev-parse", "HEAD").trim();
  const item = { repo: "repo", path: file, symbol: "f", definition: "^0$", lines: [1, 1] };
  const state = (overrides) => coverageState({
    schema_version: 1,
    repos: { repo: { synced } },
    items: [{ ...item, ...overrides }],
  }, { repo }, { head: { repo: synced } });

  assert.equal(git("show", `${synced}:${file}`), "0\n");
  assert.equal(state({}).items[0].drift, null);

  await t.test("synced range", () => {
    assert.match(state({ lines: [1, 2] }).reason ?? "", /Coverage\.json item f:/);
  });

  await t.test("restated HEAD range", () => {
    assert.match(state({ head_lines: [1, 2] }).reason ?? "", /Coverage\.json item f:/);
  });
});
