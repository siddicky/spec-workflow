// checkInputs asks git about every command token in one cat-file --batch-check, with the answers of one `cat-file -e` per token.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { checkInputs, existAtRevision, gitOk } from "../bin/lane-iter.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-perf-inputs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const bin = path.join(root, "bin");
  const log = path.join(root, "git.log");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const wt = path.join(root, "wt");
  fs.mkdirSync(path.join(wt, "d e"), { recursive: true });
  fs.mkdirSync(path.join(wt, "dir"));
  fs.writeFileSync(path.join(wt, "d e/f g.test.ts"), "x\n");
  fs.writeFileSync(path.join(wt, "a.test.ts"), "a\n");
  fs.writeFileSync(path.join(wt, "dir/q.js"), "q\n");
  fs.symlinkSync("nowhere", path.join(wt, "ln"));
  const git = (...args) => execFileSync("git", ["-C", wt, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "f@localhost");
  git("config", "user.name", "F");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`);
  git("commit", "-qm", "gitlink");
  return { wt, bin, log, base: git("rev-parse", "HEAD") };
}

test("checkInputs spawns one git cat-file for all tokens and keeps the per-token answers", (t) => {
  const { wt, bin, log, base } = fixture(t);
  const checks = [
    { ac: "AC-1", cmd: "node --test a.test.ts dir ln missing.js 'd e/f g.test.ts'" },
    { ac: "AC-2", cmd: "node --test a.test.ts dir/q.js ./dir/ ../x $HOME/y" },
  ];
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  let inputs;
  try {
    inputs = checkInputs(wt, base, checks);
  } finally {
    process.env.PATH = saved;
  }
  const calls = fs.readFileSync(log, "utf8").split("\n").filter((c) => / cat-file /.test(c));
  assert.equal(calls.length, 1, calls.join("\n"));
  assert.match(calls[0], /cat-file --batch-check$/);
  assert.deepEqual(inputs.map((i) => [i.ac, i.path]), [
    ["AC-1", "a.test.ts"], ["AC-1", "dir"], ["AC-1", "ln"], ["AC-1", "d e/f g.test.ts"],
    ["AC-2", "a.test.ts"], ["AC-2", "dir/q.js"], ["AC-2", "dir"],
  ]);
});

test("existAtRevision answers like cat-file -e for odd paths, a bad revision and blanks around a path", (t) => {
  const { wt, base } = fixture(t);
  const rels = ["a.test.ts", "d e/f g.test.ts", "d e", "ln", "dir/", "sub", "nope", "a.test.ts/x", ":a.test.ts", "a.test.ts^", "x\ty", " a.test.ts", "dir/q.js\n"];
  for (const rev of [base, "HEAD", "deadbeef", "HEAD:dir"]) {
    const got = existAtRevision(wt, rev, rels);
    for (const rel of rels) assert.equal(got.get(rel), gitOk(wt, ["cat-file", "-e", `${rev}:${rel}`]), `${rev}:${JSON.stringify(rel)}`);
  }
});
