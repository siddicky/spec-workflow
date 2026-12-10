import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpRoot, makeWorkspace, write, planText, git } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(HERE, "..", "..", "skills", "spec-flow", "scripts");
const NODE = process.execPath;
const REAL_GIT = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();

// A fake `zsh` (prints a fixed PATH after a delay) and a fake `git` (logs each call's start and end, then runs the real one).
function fakes(root, { zshPath, zshMs = 0, gitStatusMs = 0 }) {
  const bin = path.join(root, "fakebin");
  const log = path.join(root, "calls.log");
  write(path.join(bin, "zsh"), `#!${NODE}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(log)}, "zsh start " + Date.now() + "\\n");
setTimeout(() => { process.stdout.write(${JSON.stringify(zshPath)}); fs.appendFileSync(${JSON.stringify(log)}, "zsh end " + Date.now() + "\\n"); }, ${zshMs});
`);
  write(path.join(bin, "git"), `#!${NODE}
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const argv = process.argv.slice(2);
const kind = argv.includes("status") ? "status" : argv.includes("rev-parse") ? "rev-parse" : "other";
const t0 = Date.now();
fs.appendFileSync(${JSON.stringify(log)}, "git " + kind + " start " + t0 + " " + argv.join(" ") + "\\n");
const r = spawnSync(${JSON.stringify(REAL_GIT)}, argv, { stdio: ["ignore", "pipe", "inherit"] });
if (kind === "status") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${gitStatusMs});
fs.appendFileSync(${JSON.stringify(log)}, "git " + kind + " end " + Date.now() + "\\n");
process.stdout.write(r.stdout);
process.exit(r.status ?? 1);
`);
  fs.chmodSync(path.join(bin, "zsh"), 0o755);
  fs.chmodSync(path.join(bin, "git"), 0o755);
  return { bin, log, env: { ...process.env, PATH: `${bin}:${path.dirname(NODE)}:/usr/bin:/bin` } };
}
const stamps = (log) => fs.readFileSync(log, "utf8").trim().split("\n").map((l) => l.split(" "));

test("preview_plan starts the login shell before loading the parser and the repo lookup, and uses the PATH it printed", () => {
  const root = tmpRoot("rt-preview-");
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "f@localhost");
  git(repo, "config", "user.name", "f");
  const tools = path.join(root, "loginbin");
  write(path.join(tools, "zzmarker"), "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(tools, "zzmarker"), 0o755);
  const plan = path.join(repo, "p.plan.md");
  write(plan, planText({ steps: 1 }).replace("`test -f src/f1.txt`", "`zzmarker --ok`"));
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "plan");
  const run = (zshPath) => {
    const f = fakes(root, { zshPath, zshMs: 300 });
    fs.rmSync(f.log, { force: true });
    const r = spawnSync(NODE, [path.join(SCRIPTS, "preview_plan.mjs"), plan], { env: f.env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return { out: JSON.parse(r.stdout), calls: stamps(f.log) };
  };
  const withTool = run(`${tools}:/usr/bin:/bin`);
  assert.deepEqual(withTool.out.tasks[0].checks, ["AC-1: zzmarker --ok"], "a command only the login PATH resolves is kept");
  const without = run("/usr/bin:/bin");
  assert.deepEqual(without.out.tasks[0].checks, [], "and not taken as a check when the login PATH lacks it");
  // the shell was started before git was first asked for the plan's toplevel
  const zshStart = Number(withTool.calls.find((c) => c[0] === "zsh" && c[1] === "start")[2]);
  const firstGit = Number(withTool.calls.find((c) => c[0] === "git")[2 + 1]);
  assert.ok(zshStart <= firstGit, `zsh started at ${zshStart}, first git at ${firstGit}`);
});

test("preview_plan exits with its usage error without waiting for the login shell", () => {
  const root = tmpRoot("rt-preview-usage-");
  const f = fakes(root, { zshPath: "/usr/bin", zshMs: 3000 });
  const t = Date.now();
  const r = spawnSync(NODE, [path.join(SCRIPTS, "preview_plan.mjs")], { env: f.env, encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: preview_plan/);
  assert.ok(Date.now() - t < 2500);
});
