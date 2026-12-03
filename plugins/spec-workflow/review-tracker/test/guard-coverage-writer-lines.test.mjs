import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { driftReport } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("a terminal newline does not add a writer scan line", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-writer-lines-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: repo, encoding: "utf8" }).trim();

  git("init", "--quiet", "--object-format=sha1");
  fs.writeFileSync(path.join(repo, "code.js"), "function f() {}\n");
  git("add", "--", "code.js");
  git("commit", "--quiet", "-m", "Add a one-line file");
  const synced = git("rev-parse", "HEAD");

  const report = driftReport({
    schema_version: 1,
    repos: { repo: { synced } },
    items: [{
      repo: "repo", path: "code.js", symbol: "f",
      definition: "^function f\\(", lines: [1, 1],
    }],
    writers: [{ repo: "repo", pattern: "^$" }],
  }, { repo });

  assert.deepEqual(report.lines, []);
  assert.equal(report.findings, 0);
});
