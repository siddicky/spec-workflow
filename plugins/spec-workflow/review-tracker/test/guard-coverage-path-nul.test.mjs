import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { coverageState } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("an impossible item path returns a coverage validation reason", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-path-nul-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: repo, encoding: "utf8" }).trim();

  git("init", "--quiet", "--object-format=sha1");
  const file = "fixture/covered.rc";
  fs.mkdirSync(path.join(repo, "fixture"));
  fs.writeFileSync(path.join(repo, file), "0\n");
  git("add", "--", file);
  git("commit", "--quiet", "-m", "Add covered fixture");
  const synced = git("rev-parse", "HEAD");
  const coverage = {
    schema_version: 1,
    repos: { repo: { synced } },
    items: [{ repo: "repo", path: file + "\0suffix", symbol: "fixture", definition: "^0$", lines: [1, 1] }],
  };

  const result = coverageState(coverage, { repo });
  assert.match(result.reason ?? "", /^Coverage\.json item /);
});
