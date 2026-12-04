import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { coverageState } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("a restated HEAD range must contain the covered definition", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-head-lines-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: repo, encoding: "utf8" }).trim();

  git("init", "--quiet", "--object-format=sha1");
  const file = path.join(repo, "a.js");
  fs.writeFileSync(file, "function f() {\n  return 1;\n}\n");
  git("add", "--", "a.js");
  git("commit", "--quiet", "-m", "Add covered function");
  const synced = git("rev-parse", "HEAD");
  fs.writeFileSync(file, "function g() {\n  return 1;\n}\n");
  git("commit", "--quiet", "-am", "Replace covered definition");
  const head = git("rev-parse", "HEAD");

  const coverage = {
    schema_version: 1,
    repos: { repo: { synced } },
    items: [{
      repo: "repo", path: "a.js", symbol: "f", definition: "^function f\\(",
      lines: [1, 3], head_lines: [1, 3],
    }],
  };
  assert.deepEqual(coverageState(coverage, { repo }), {
    reason: `Coverage.json item f: definition not found in a.js at ${head.slice(0, 8)}`,
  });
});
