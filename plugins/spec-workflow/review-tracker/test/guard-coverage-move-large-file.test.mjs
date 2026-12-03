import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { driftReport } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("an unchanged function can move into a file over 1 MiB", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-move-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null",
    ...args,
  ], { cwd: repo, encoding: "utf8" }).trim();

  git("init", "--quiet", "--object-format=sha1");
  const original = path.join(repo, "original.js");
  const destination = path.join(repo, "destination.js");
  const definition = "function f() { return 1; }\n";
  fs.writeFileSync(original, definition);
  git("add", "--", "original.js");
  git("commit", "--quiet", "-m", "Add covered function");
  const synced = git("rev-parse", "HEAD");

  fs.writeFileSync(original, "// f was moved\n");
  fs.writeFileSync(destination, definition + "// padding\n".repeat(100_000));
  git("add", "--", "original.js", "destination.js");
  git("commit", "--quiet", "-m", "Move covered function unchanged");

  const coverage = {
    schema_version: 1,
    repos: { repo: { synced } },
    items: [{
      repo: "repo", path: "original.js", symbol: "f",
      definition: "^function f\\(", lines: [1, 1],
    }],
  };
  assert.deepEqual(driftReport(coverage, { repo }).lines, [
    "moved f -> destination.js:1",
  ]);
});
