// A workspace check is written `SR_REPO=<alias> <command>`; the alias names the repo the check runs in. A negated one, `SR_REPO=api ! cmd`,
// used to reach sh as a program named `!` (exit 127). The runner now hands sh the command without the prefix and the alias in its
// environment; the check's stored text, its id and its repo are what the manifest said.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const WM = new URL("../bin/wave-merge.mjs", import.meta.url).pathname;
const GIT_ID = ["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false"];
const git = (cwd, ...args) => execFileSync("git", [...GIT_ID, ...args], { cwd, encoding: "utf8" }).trim();

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-negated-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ws = path.join(root, "ws");
  fs.mkdirSync(ws);
  const repos = {};
  for (const alias of ["api", "web"]) {
    const repo = path.join(root, alias);
    fs.mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, `${alias}.txt`), `${alias}\n`);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "base");
    git(repo, "branch", "integ");
    git(repo, "checkout", "-q", "-b", `lane-${alias}`, "main");
    fs.writeFileSync(path.join(repo, `${alias}-lane.txt`), "lane\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "lane");
    git(repo, "checkout", "-q", "main");
    repos[alias] = repo;
  }
  const manifest = (checks) => ({
    wave: 1,
    lanes: [],
    repos: ["api", "web"].map((alias) => ({ alias, repo: repos[alias], worktree: path.join(ws, alias), branch: "integ", lanes: [{ id: `L-${alias}`, task_id: `T-${alias}`, branch: `lane-${alias}` }] })),
    checks,
  });
  const run = (checks) => {
    const file = path.join(root, "manifest.json");
    const out = path.join(root, `out-${Math.random().toString(36).slice(2)}`);
    fs.writeFileSync(file, JSON.stringify(manifest(checks)));
    const r = spawnSync(process.execPath, [WM, "--manifest", file, "--out-dir", out, "--path-env", process.env.PATH, "--workspace-root", ws], { encoding: "utf8" });
    return { status: r.status, stderr: r.stderr, result: JSON.parse(fs.readFileSync(path.join(out, "result.json"), "utf8")) };
  };
  return { run, ws };
}

const CHECKS = {
  verification: [{ cmd: "SR_REPO=api ! test -f nope.txt" }, { cmd: "SR_REPO=web ! (test -f web.txt && test -f nope.txt)" }],
  merge: [{ ac: "AC-1", cmd: "SR_REPO=api ! test -f nope.txt" }],
  local: [{ task_id: "T-web", ac: "AC-2", cmd: "SR_REPO=web ! test -f nope.txt" }],
};

test("a negated check behind an SR_REPO prefix passes in a workspace merge, keeping its text and naming its repo", (t) => {
  const { run } = workspace(t);
  const { result, stderr } = run(CHECKS);
  assert.equal(result.error, undefined, stderr);
  assert.equal(result.all_checks_passed, true);
  for (const [list, expected] of [["verification", CHECKS.verification], ["merge_checks", CHECKS.merge], ["local_checks", CHECKS.local]]) {
    assert.equal(result[list].length, expected.length, list);
    result[list].forEach((row, i) => {
      assert.equal(row.exit, 0, `${list}[${i}]: ${row.cmd}`);
      assert.equal(row.cmd, expected[i].cmd, `${list}[${i}] keeps the manifest's text byte for byte`);
      assert.equal(row.repo, expected[i].cmd.match(/^SR_REPO=(\w+)/)[1], `${list}[${i}] names its repo`);
    });
  }
});

test("a negated check that must fail still fails in a workspace merge", (t) => {
  const { run } = workspace(t);
  const { result } = run({ verification: [{ cmd: "SR_REPO=api ! test -f api.txt" }, { cmd: "SR_REPO=web ! (test -f web.txt && true)" }] });
  assert.equal(result.error, undefined);
  assert.equal(result.all_checks_passed, false);
  assert.deepEqual(result.verification.map((r) => r.exit), [1, 1]);
});

test("the check runs in the repo its prefix names, and sees the alias in its environment", (t) => {
  const { run } = workspace(t);
  const { result } = run({ verification: [{ cmd: 'SR_REPO=web ! test "$SR_REPO" != web' }, { cmd: "SR_REPO=api test -f api-lane.txt && test ! -f web-lane.txt" }] });
  assert.equal(result.all_checks_passed, true, JSON.stringify(result.verification.map((r) => [r.cmd, r.exit])));
});
