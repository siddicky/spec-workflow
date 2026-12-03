import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  coverageState,
  driftReport,
} from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("a writer exclusion for a nonexistent committed file makes coverage stale", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-excluded-path-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: repo, encoding: "utf8" }).trim();

  git("init", "--quiet", "--object-format=sha1");
  const fixture = "fixture/covered.rc";
  fs.mkdirSync(path.join(repo, "fixture"));
  fs.writeFileSync(path.join(repo, fixture), "0\n");
  git("add", "--", fixture);
  git("commit", "--quiet", "-m", "Add covered fixture");
  const synced = git("rev-parse", "HEAD");

  const coverage = {
    schema_version: 1,
    repos: { repo: { synced } },
    items: [{ repo: "repo", path: fixture, symbol: "fixture", definition: "^0$", lines: [1, 1] }],
    writers: [{ repo: "repo", pattern: "^writeState[(][)]$" }],
  };
  assert.equal(driftReport(coverage, { repo }).findings, 0);
  coverage.excluded_writers = [{
    repo: "repo",
    path: "missing/guard-coverage-writer.js",
    text: "writeState()",
    reason: "intentional writer",
  }];
  const results = [coverageState(coverage, { repo }), driftReport(coverage, { repo })];
  assert.deepEqual(results.map(({ reason }) => typeof reason), ["string", "string"]);
});
