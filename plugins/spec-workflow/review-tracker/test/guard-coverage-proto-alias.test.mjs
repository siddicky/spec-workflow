import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { coverageState, readCoverage } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("a declared __proto__ alias survives serialization of coverage state", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-proto-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: repo, encoding: "utf8" }).trim();

  git("init", "--quiet", "--object-format=sha1");
  fs.writeFileSync(path.join(repo, "a.js"), "function f() {}\n");
  git("add", "--", "a.js");
  git("commit", "--quiet", "-m", "Add covered function");
  const synced = git("rev-parse", "HEAD");
  const alias = "__proto__";
  const registry = {
    schema_version: 1,
    repos: { [alias]: { synced } },
    items: [{
      repo: alias, path: "a.js", symbol: "f",
      definition: "^function f\\(", lines: [1, 1],
    }],
  };
  fs.writeFileSync(path.join(repo, "Coverage.json"), JSON.stringify(registry));

  const { coverage } = readCoverage(repo);
  const state = coverageState(coverage, { [alias]: repo });
  const serialized = JSON.parse(JSON.stringify(state));
  assert.deepEqual(serialized.repos, { [alias]: { synced, head: synced } });
});
