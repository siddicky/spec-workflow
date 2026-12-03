import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { coverageState } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("a synced annotated tag object ID is rejected as a non-commit", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-tag-object-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", "-c", "tag.gpgSign=false",
    "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: repo, encoding: "utf8" }).trim();

  git("init", "--quiet", "--object-format=sha1");
  fs.writeFileSync(path.join(repo, "a.js"), "function f() {}\n");
  git("add", "--", "a.js");
  git("commit", "--quiet", "-m", "Add covered function");
  git("tag", "-a", "-m", "Fixture tag", "fixture");
  const synced = git("rev-parse", "refs/tags/fixture");
  assert.equal(git("cat-file", "-t", synced), "tag");

  const coverage = {
    schema_version: 1,
    repos: { repo: { synced } },
    items: [{
      repo: "repo", path: "a.js", symbol: "f",
      definition: "^function f\\(", lines: [1, 1],
    }],
  };
  assert.deepEqual(coverageState(coverage, { repo }), {
    reason: `Coverage.json repos.repo.synced ${synced.slice(0, 8)} is not a commit of repo`,
  });
});
