import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readCoverage } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("readCoverage accepts uppercase hexadecimal in the synced revision", (t) => {
  const model = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-uppercase-"));
  t.after(() => fs.rmSync(model, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: model, encoding: "utf8" }).trim();
  git("init", "--quiet", "--object-format=sha1");
  fs.writeFileSync(path.join(model, "a.js"), "function f() {}\n");
  git("add", "--", "a.js");
  git("commit", "--quiet", "-m", "Add covered file");
  const synced = git("rev-parse", "HEAD").toUpperCase();
  assert.match(synced, /^[0-9A-F]{40}$/);
  assert.match(synced, /[A-F]/);
  const coverage = {
    schema_version: 1,
    repos: { repo: { synced } },
    items: [{
      repo: "repo", path: "a.js", symbol: "f",
      definition: "^function f\\(", lines: [1, 1],
    }],
  };
  fs.writeFileSync(path.join(model, "Coverage.json"), JSON.stringify(coverage));
  assert.deepEqual(readCoverage(model), { coverage });
});
