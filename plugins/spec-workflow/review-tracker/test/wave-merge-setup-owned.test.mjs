import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// A recipe setup runs once on the base (baseline) and again after every merge, in a worktree that is reused for the
// next wave. git clean -fd keeps ignored files, so a setup that is not idempotent (mkdir, cp -n) would fail on its own
// earlier output. The merge removes exactly what an earlier setup wrote, and nothing else.
const WM = new URL("../bin/wave-merge.mjs", import.meta.url).pathname;
const GIT_ID = ["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false"];
const git = (cwd, ...args) => execFileSync("git", [...GIT_ID, ...args], { cwd, encoding: "utf8" }).trim();

function makeRepo(t, name = "repo") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-setup-owned-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, name);
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, ".gitignore"), "setup.marker\npartial.out\nscratch.cache\ncache/\nbuild/\n");
  fs.writeFileSync(path.join(repo, "base.txt"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  git(repo, "branch", "integ");
  for (const lane of ["lane1", "lane2"]) {
    git(repo, "checkout", "-q", "-b", lane, "main");
    fs.writeFileSync(path.join(repo, `${lane}.txt`), `${lane}\n`);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", lane);
  }
  git(repo, "checkout", "-q", "main");
  return { root, repo, wt: path.join(root, "wt-merge"), out: (n) => path.join(root, `out-${n}`) };
}

function wave(env, n, manifest, { alias = null, extraArgs = [] } = {}) {
  const file = path.join(env.root, `manifest-${n}.json`);
  fs.writeFileSync(file, JSON.stringify(manifest));
  const args = alias
    ? ["--manifest", file, "--out-dir", env.out(n), "--path-env", process.env.PATH, "--workspace-root", path.join(env.root, "ws")]
    : ["--repo", env.repo, "--worktree", env.wt, "--branch", "integ", "--manifest", file, "--out-dir", env.out(n), "--path-env", process.env.PATH];
  const r = spawnSync(process.execPath, [WM, ...args, ...extraArgs], { encoding: "utf8" });
  const result = JSON.parse(fs.readFileSync(path.join(env.out(n), "result.json"), "utf8"));
  return { ...r, result };
}

const lane = (id, branch) => ({ id, task_id: id.replace("L", "T"), branch });
const exists = (...p) => fs.existsSync(path.join(...p));

test("a setup that is not idempotent runs again after the baseline, in one merge", (t) => {
  const env = makeRepo(t);
  const r = wave(env, 1, { wave: 1, baseline: true, lanes: [lane("L-1", "lane1")], setup: [{ cmd: "test ! -e setup.marker && touch setup.marker" }], checks: { verification: [{ cmd: "test -f setup.marker" }] } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.result.error, undefined);
  assert.equal(r.result.all_checks_passed, true);
  assert.equal(r.result.merged.length, 1);
});

test("a setup that is not idempotent runs again in the next wave's reused worktree", (t) => {
  const env = makeRepo(t);
  const setup = [{ cmd: "test ! -e setup.marker && touch setup.marker" }];
  const first = wave(env, 1, { wave: 1, baseline: true, lanes: [lane("L-1", "lane1")], setup, checks: {} });
  assert.equal(first.result.error, undefined);
  const second = wave(env, 2, { wave: 2, lanes: [lane("L-2", "lane2")], setup, checks: { local: [{ cmd: "test -f setup.marker" }] } });
  assert.equal(second.result.error, undefined);
  assert.equal(second.result.merged.length, 1);
  assert.equal(second.result.all_checks_passed, true);
});

test("an ignored file nobody's setup wrote is kept", (t) => {
  const env = makeRepo(t);
  git(env.repo, "worktree", "add", "-q", env.wt, "integ");
  fs.writeFileSync(path.join(env.wt, "scratch.cache"), "mine\n");
  fs.mkdirSync(path.join(env.wt, "build"));
  fs.writeFileSync(path.join(env.wt, "build", "keep.o"), "mine\n");
  const setup = [{ cmd: "test ! -e setup.marker && touch setup.marker" }];
  assert.equal(wave(env, 1, { wave: 1, baseline: true, lanes: [lane("L-1", "lane1")], setup, checks: {} }).result.error, undefined);
  // and one that appears between waves
  fs.writeFileSync(path.join(env.wt, "build", "later.o"), "mine\n");
  assert.equal(wave(env, 2, { wave: 2, lanes: [lane("L-2", "lane2")], setup, checks: {} }).result.error, undefined);
  assert.equal(fs.readFileSync(path.join(env.wt, "scratch.cache"), "utf8"), "mine\n");
  assert.equal(exists(env.wt, "build", "keep.o"), true);
  assert.equal(exists(env.wt, "build", "later.o"), true);
  assert.equal(exists(env.wt, "setup.marker"), true);
});

test("setup output inside an ignored directory that already existed is cleaned, its other contents are not", (t) => {
  const env = makeRepo(t);
  git(env.repo, "worktree", "add", "-q", env.wt, "integ");
  fs.mkdirSync(path.join(env.wt, "cache"));
  fs.writeFileSync(path.join(env.wt, "cache", "existing.txt"), "mine\n");
  const setup = [{ cmd: "test ! -e cache/setup.out && touch cache/setup.out" }];
  const first = wave(env, 1, { wave: 1, baseline: true, lanes: [lane("L-1", "lane1")], setup, checks: {} });
  assert.equal(first.result.error, undefined);
  const second = wave(env, 2, { wave: 2, lanes: [lane("L-2", "lane2")], setup, checks: {} });
  assert.equal(second.result.error, undefined);
  assert.equal(exists(env.wt, "cache", "existing.txt"), true);
  assert.equal(exists(env.wt, "cache", "setup.out"), true);
});

test("a directory a setup created is removed whole before the next setup", (t) => {
  const env = makeRepo(t);
  const setup = [{ cmd: "mkdir build && touch build/out.o" }];
  assert.equal(wave(env, 1, { wave: 1, baseline: true, lanes: [lane("L-1", "lane1")], setup, checks: {} }).result.error, undefined);
  assert.equal(wave(env, 2, { wave: 2, lanes: [lane("L-2", "lane2")], setup, checks: {} }).result.error, undefined);
});

test("what a failed setup left behind is cleaned before the retry", (t) => {
  const env = makeRepo(t);
  const flag = path.join(env.root, "ready.flag");
  const setup = [{ cmd: `test ! -e partial.out && touch partial.out && test -e ${flag}` }];
  const failed = wave(env, 1, { wave: 1, baseline: true, lanes: [lane("L-1", "lane1")], setup, checks: {} });
  assert.match(failed.result.error, /environment setup failed/);
  fs.writeFileSync(flag, "");
  const retry = wave(env, 2, { wave: 1, baseline: true, lanes: [lane("L-1", "lane1")], setup, checks: {} });
  assert.equal(retry.result.error, undefined);
  assert.equal(retry.result.merged.length, 1);
});

test("a workspace merge cleans each repo's setup output", (t) => {
  const api = makeRepo(t, "api");
  const web = (() => {
    const w = makeRepo(t, "web");
    return w;
  })();
  const ws = path.join(api.root, "ws");
  fs.mkdirSync(ws, { recursive: true });
  const repos = (laneApi, laneWeb) => [
    { alias: "api", repo: api.repo, worktree: path.join(ws, "api"), branch: "integ", lanes: [lane(laneApi[0], laneApi[1])] },
    { alias: "web", repo: web.repo, worktree: path.join(ws, "web"), branch: "integ", lanes: [lane(laneWeb[0], laneWeb[1])] },
  ];
  const setup = [{ cmd: "SR_REPO=api test ! -e setup.marker && touch setup.marker" }, { cmd: "SR_REPO=web test ! -e setup.marker && touch setup.marker" }];
  const first = wave(api, 1, { wave: 1, baseline: true, repos: repos(["L-1", "lane1"], ["L-2", "lane1"]), lanes: [], setup, checks: { verification: [{ cmd: "SR_REPO=api test -f setup.marker" }] } }, { alias: "api" });
  assert.equal(first.result.error, undefined, first.stderr);
  assert.equal(first.result.all_checks_passed, true);
  const second = wave(api, 2, { wave: 2, repos: repos(["L-3", "lane2"], ["L-4", "lane2"]), lanes: [], setup, checks: { local: [{ cmd: "SR_REPO=web test -f setup.marker" }] } }, { alias: "api" });
  assert.equal(second.result.error, undefined, second.stderr);
  assert.equal(second.result.all_checks_passed, true);
  assert.equal(second.result.merged.length, 2);
});

test("what a setup wrote before the merge was killed is cleaned before the next one", async (t) => {
  const env = makeRepo(t);
  const file = path.join(env.root, "manifest-1.json");
  fs.writeFileSync(file, JSON.stringify({ wave: 1, baseline: true, lanes: [lane("L-1", "lane1")], setup: [{ cmd: "touch partial.out && sleep 60" }], checks: {} }));
  const child = spawn(process.execPath, [WM, "--repo", env.repo, "--worktree", env.wt, "--branch", "integ", "--manifest", file, "--out-dir", env.out(1), "--path-env", process.env.PATH], { stdio: "ignore", detached: true });
  t.after(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} });
  for (let i = 0; i < 200 && !exists(env.wt, "partial.out"); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(exists(env.wt, "partial.out"), true);
  process.kill(-child.pid, "SIGKILL"); // the merge and its setup die together: nothing records what the setup wrote
  await new Promise((r) => setTimeout(r, 200));
  const retry = wave(env, 2, { wave: 1, baseline: true, lanes: [lane("L-1", "lane1")], setup: [{ cmd: "test ! -e partial.out && touch partial.out" }], checks: {} });
  assert.equal(retry.result.error, undefined);
  assert.equal(retry.result.merged.length, 1);
});
