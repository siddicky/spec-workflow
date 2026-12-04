import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { driftReport } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("a covered writer stays covered with a repository-relative ./ path", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-path-writer-"));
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
    items: [{ repo: "repo", path: "./" + file, symbol: "fixture", definition: "^0$", lines: [1, 1] }],
    writers: [{ repo: "repo", pattern: "^0$" }],
  };

  const result = driftReport(coverage, { repo });
  assert.equal(result.reason, undefined);
  assert.equal(result.lines.includes("new writer " + file + ":1"), false);
});
