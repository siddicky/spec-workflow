// loadRecipe asks git which secret_files entries are ignored in one `check-ignore --stdin` and gets the answers of one
// `check-ignore -q` per entry: negated patterns, directories, duplicates and a failing git included.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadRecipe } from "../server/environment.mjs";

function fixture(t, { git = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "perf-vmap-secret-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  if (git) execFileSync("git", ["init", "-q", repo]);
  fs.writeFileSync(path.join(repo, ".gitignore"), "*.env\n!keep.env\nsec/\n");
  fs.mkdirSync(path.join(repo, ".spec-ralph"));
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  const log = path.join(root, "git.log");
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\ncase "$*" in *check-ignore*) [ -n "$FAIL_CI" ] && case "$*" in *"$FAIL_CI"*) echo fatal: injected >&2; exit 128;; esac;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const write = (secret_files) => fs.writeFileSync(path.join(repo, ".spec-ralph", "environment.json"), JSON.stringify({
    version: 1, base_branch: "main", services: ["app"], secret_files,
    compose: { services: { app: { image: "example:1" } } },
  }));
  const run = (fn) => {
    fs.rmSync(log, { force: true });
    const saved = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${saved}`;
    try {
      return fn();
    } finally {
      process.env.PATH = saved;
    }
  };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter((c) => / check-ignore /.test(c)) : []);
  return { repo, write, run, calls };
}

test("secret_files: one check-ignore for all entries, same problems as one -q per entry", (t) => {
  const { repo, write, run, calls } = fixture(t);
  const entries = ["a.env", "keep.env", "sec/x", "plain", "plain", "./plain", "../out", "/abs", "", 7, "sec", "c/keep.env"];
  write(entries);
  const loaded = run(() => loadRecipe(repo));
  assert.equal(calls().length, 1, calls().join("\n"));
  assert.match(calls()[0], /check-ignore -z -v -n --stdin$/);
  const expected = [];
  const isIgnored = (rel) => spawnSync("git", ["-C", repo, "check-ignore", "-q", "--", rel]).status === 0;
  for (const e of entries) {
    if (typeof e !== "string" || e === "") expected.push(`secret_files entry ${JSON.stringify(e)} is not a non-empty string`);
    else if (e === "/abs") expected.push("secret_files entry /abs is absolute; use a path relative to the repo");
    else if (e === "../out") expected.push("secret_files entry ../out leaves the repo");
    else if (!isIgnored(e)) expected.push(`secret_files entry ${e} is not ignored by git`);
  }
  assert.deepEqual(loaded.problems.filter((p) => p.startsWith("secret_files entry")), expected);
  assert.ok(expected.some((p) => p.includes("keep.env")) && expected.some((p) => p.includes("plain")), "negated and unmatched entries are reported");
});

test("secret_files: all ignored, and a single entry, keep their answers", (t) => {
  const { repo, write, run, calls } = fixture(t);
  write(["a.env", "b.env"]);
  assert.deepEqual(run(() => loadRecipe(repo)).problems, []);
  assert.equal(calls().length, 1);
  write(["a.env"]);
  assert.deepEqual(run(() => loadRecipe(repo)).problems, []);
  assert.match(calls()[0], /check-ignore -q -- a\.env$/);
});

test("secret_files: a failed batch falls back to one -q per entry, and a failing -q throws as before", (t) => {
  const { repo, write, run, calls } = fixture(t);
  write(["a.env", "plain", "b.env"]);
  process.env.FAIL_CI = "--stdin";
  t.after(() => delete process.env.FAIL_CI);
  const loaded = run(() => loadRecipe(repo));
  assert.deepEqual(loaded.problems, ["secret_files entry plain is not ignored by git"]);
  assert.equal(calls().length, 4);
  process.env.FAIL_CI = "check-ignore";
  assert.throws(() => run(() => loadRecipe(repo)), (e) => /check-ignore -q -- a\.env.*exit 128/s.test(e.message));
  assert.equal(calls().length, 2);
});
