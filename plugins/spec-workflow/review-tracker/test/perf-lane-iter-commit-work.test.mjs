// commitWork lists only node_modules entries of the index, and lists the index once when the vendored add did not run.
// A git shim on PATH records every invocation, so the test counts spawns without a source seam.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { commitWork } from "../bin/lane-iter.mjs";

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-perf-commit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const bin = path.join(root, "bin");
  const log = path.join(root, "git.log");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const wt = path.join(root, "wt");
  fs.mkdirSync(wt);
  const git = (...args) => execFileSync("git", ["-C", wt, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "f@localhost");
  git("config", "user.name", "F");
  return { wt, git, log, bin };
}

function spawned(log, ctx, fn) {
  fs.rmSync(log, { force: true });
  const saved = process.env.PATH;
  process.env.PATH = `${ctx.bin}${path.delimiter}${saved}`;
  try {
    fn();
  } finally {
    process.env.PATH = saved;
  }
  return fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
}

test("commitWork without vendored directories lists only node_modules index entries, once", (t) => {
  const ctx = setup(t);
  fs.writeFileSync(path.join(ctx.wt, "a.txt"), "a\n");
  ctx.git("add", "-A");
  ctx.git("commit", "-qm", "base");
  fs.writeFileSync(path.join(ctx.wt, "b.txt"), "b\n");
  fs.mkdirSync(path.join(ctx.wt, "node_modules/x"), { recursive: true });
  fs.writeFileSync(path.join(ctx.wt, "node_modules/x/i.js"), "1\n");
  const calls = spawned(ctx.log, ctx, () => assert.equal(commitWork(ctx.wt, "lane", 1), true));
  const lists = calls.filter((c) => / ls-files /.test(c));
  assert.equal(lists.length, 1, calls.join("\n"));
  assert.match(lists[0], /-- :\(glob\)\*\*\/node_modules\/\*\*$/);
  assert.equal(calls.filter((c) => / ls-tree /.test(c)).length, 1);
  assert.deepEqual(ctx.git("ls-tree", "-r", "HEAD", "--name-only").split("\n"), ["a.txt", "b.txt"]);
});

test("commitWork reads the index once when every vendored directory is gone, and twice when it adds under one", (t) => {
  const ctx = setup(t);
  fs.mkdirSync(path.join(ctx.wt, "v/node_modules/a"), { recursive: true });
  fs.writeFileSync(path.join(ctx.wt, "v/node_modules/a/i.js"), "1\n");
  fs.writeFileSync(path.join(ctx.wt, "r.txt"), "r\n");
  ctx.git("add", "-A");
  ctx.git("commit", "-qm", "base");
  // present in HEAD, gone from the index and the worktree: nothing to stage
  ctx.git("rm", "-rq", "--cached", "v");
  fs.rmSync(path.join(ctx.wt, "v"), { recursive: true });
  fs.writeFileSync(path.join(ctx.wt, "c.txt"), "c\n");
  const gone = spawned(ctx.log, ctx, () => assert.equal(commitWork(ctx.wt, "lane", 1), true));
  assert.equal(gone.filter((c) => / ls-files /.test(c)).length, 1, gone.join("\n"));

  // a vendored directory that is still there is added, so the index is read again afterwards
  fs.mkdirSync(path.join(ctx.wt, "w/node_modules/a"), { recursive: true });
  fs.writeFileSync(path.join(ctx.wt, "w/node_modules/a/i.js"), "1\n");
  ctx.git("add", "-A");
  ctx.git("commit", "-qm", "vendor w");
  fs.writeFileSync(path.join(ctx.wt, "w/node_modules/a/new.js"), "2\n");
  const kept = spawned(ctx.log, ctx, () => assert.equal(commitWork(ctx.wt, "lane", 2), true));
  assert.equal(kept.filter((c) => / ls-files /.test(c)).length, 2, kept.join("\n"));
  assert.ok(ctx.git("ls-tree", "-r", "HEAD", "--name-only").split("\n").includes("w/node_modules/a/new.js"));
});
