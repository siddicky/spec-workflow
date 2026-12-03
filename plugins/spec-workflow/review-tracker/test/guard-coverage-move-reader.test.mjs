// The drift of a covered item depends only on its content and location, never on which reader ran: the move scan reads every
// regular file whole, while the writer scan keeps its 1 MiB text-file limit (KI-2).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { driftReport } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

function fixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-reader-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null",
    ...args,
  ], { cwd: repo, encoding: "utf8" }).trim();
  git("init", "--quiet", "--object-format=sha1");
  return { repo, git };
}

const definition = "function f() { return 1; }\n";
const coverageFor = (synced, extra = {}) => ({
  schema_version: 1,
  repos: { repo: { synced } },
  items: [{ repo: "repo", path: "original.js", symbol: "f", definition: "^function f\\(", lines: [1, 1] }],
  ...extra,
});

test("an unchanged function moved into a file containing a NUL byte is moved", (t) => {
  const { repo, git } = fixture(t);
  fs.writeFileSync(path.join(repo, "original.js"), definition);
  git("add", "-A");
  git("commit", "--quiet", "-m", "Add covered function");
  const synced = git("rev-parse", "HEAD");

  fs.writeFileSync(path.join(repo, "original.js"), "// f was moved\n");
  fs.writeFileSync(path.join(repo, "destination.js"), definition + "const tail = '\0';\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "Move covered function unchanged");

  assert.deepEqual(driftReport(coverageFor(synced), { repo }).lines, ["moved f -> destination.js:1"]);
});

test("the writer scan still skips a file over 1 MiB (KI-2)", (t) => {
  const { repo, git } = fixture(t);
  fs.writeFileSync(path.join(repo, "original.js"), definition);
  git("add", "-A");
  git("commit", "--quiet", "-m", "Add covered function");
  const synced = git("rev-parse", "HEAD");

  fs.writeFileSync(path.join(repo, "big.js"), "state.status = 1;\n" + "// padding\n".repeat(100_000));
  fs.writeFileSync(path.join(repo, "small.js"), "state.status = 2;\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "Add writers");

  const coverage = coverageFor(synced, { writers: [{ repo: "repo", pattern: "state\\.status = " }] });
  assert.deepEqual(driftReport(coverage, { repo }).lines, ["new writer small.js:1"]);
});
