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

test("workspace_info runs the per-repo git status calls at once and keeps the plan's order", () => {
  const root = tmpRoot("rt-wsinfo-");
  const names = ["alpha", "beta", "gamma", "delta"];
  const { ws, repos } = makeWorkspace(root, "workspace", names, { recipe: "none" });
  for (const a of ["gamma", "alpha"]) fs.appendFileSync(path.join(repos[a], "README.md"), "changed\n");
  const plan = path.join(ws, "multi.plan.md");
  // aliases in an order that is neither the directory order nor sorted
  write(plan, planText({ steps: 4, repos: ["gamma", "beta", "alpha", "delta"] }));
  const f = fakes(root, { zshPath: "/usr/bin", gitStatusMs: 400 });
  const t = Date.now();
  const r = spawnSync(NODE, [path.join(SCRIPTS, "workspace_info.mjs"), ws, "--plan", plan], { env: f.env, encoding: "utf8" });
  const elapsed = Date.now() - t;
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.plan.dirty, ["gamma", "alpha"]);
  assert.deepEqual(out.plan.repos, ["gamma", "beta", "alpha", "delta"]);
  const calls = stamps(f.log).filter((c) => c[0] === "git" && c[1] === "status");
  const starts = calls.filter((c) => c[2] === "start").map((c) => Number(c[3]));
  const ends = calls.filter((c) => c[2] === "end").map((c) => Number(c[3]));
  assert.equal(starts.length, 4);
  // every status started before the first one finished
  assert.ok(Math.max(...starts) < Math.min(...ends), `starts ${starts} ends ${ends}`);
  assert.ok(elapsed < 4 * 400 + 800, `took ${elapsed} ms`);
});
