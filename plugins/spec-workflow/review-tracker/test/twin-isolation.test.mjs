import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { TRACKER_ROOT, cleanChildEnv, initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { runTwins } from "../bin/twin-run.mjs";

const T = setupTestEnv("rt-twin-isolation-");
after(T.cleanup);

const PATH_ENV = [path.dirname(process.execPath), process.env.PATH].join(path.delimiter);
const CHECK = "node --test test/calc.test.mjs";
const CHECKS = [{ ac: "AC-1", cmd: CHECK, check_kind: "behavioral_test" }];
const CALC = "export const four = () => 4;\nexport const label = () => \"four\";\n";
const testFile = (body) => `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { four } from "../src/calc.mjs";
test("gives 4", async () => {
  ${body}
  assert.equal(four(), 4);
});
`;
const WRONG = [{ file: "src/calc.mjs", before: "=> 4;", after: "=> 41213;" }];
const UNNOTICED = [{ file: "src/calc.mjs", before: '"four"', after: '"five"' }];

const sh = (cwd, ...args) => {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: cleanChildEnv() });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trimEnd();
};

let laneNo = 0;
// A repo whose lane worktree lies inside the checkout, as in a build.
function makeLane({ body = "" } = {}) {
  const root = path.join(T.root, `case-${++laneNo}`);
  const repo = initGitRepo(path.join(root, "repo"), { "src/calc.mjs": CALC, "test/calc.test.mjs": testFile(body), "notes.txt": "committed\n", ".gitignore": "cache/\n.spec-ralph/\n" });
  const worktree = path.join(repo.dir, ".spec-ralph", "worktrees", "L-1");
  repo.git("worktree", "add", "-q", "-b", "lane", worktree);
  const dir = path.join(root, "twins");
  fs.mkdirSync(dir);
  const lane = { root, repo: repo.dir, worktree, headSha: repo.head(), dir, outDir: path.join(root, "out") };
  lane.twins = (edits) => Object.entries(edits).map(([pin, list]) => {
    fs.writeFileSync(path.join(dir, `${pin}.json`), JSON.stringify({ edits: list }));
    return { pin, ac: "AC-1", wrong_answer: "returns 41213", cmd: CHECK, files: ["src"] };
  });
  return lane;
}

function dirty(lane) {
  fs.writeFileSync(path.join(lane.worktree, "notes.txt"), "not committed yet\n");
  fs.writeFileSync(path.join(lane.worktree, "draft.txt"), "untracked\n");
  fs.mkdirSync(path.join(lane.worktree, "cache"));
  fs.writeFileSync(path.join(lane.worktree, "cache", "built"), "ignored\n");
  fs.writeFileSync(path.join(lane.repo, "notes.txt"), "the operator's own edit\n");
}
const stateOf = (dir) => ({
  branch: sh(dir, "symbolic-ref", "HEAD"),
  head: sh(dir, "rev-parse", "HEAD"),
  status: sh(dir, "status", "--porcelain", "--ignored"),
  notes: fs.readFileSync(path.join(dir, "notes.txt"), "utf8"),
});
const assertNoTwinWorktree = (lane) => {
  assert.doesNotMatch(sh(lane.repo, "worktree", "list", "--porcelain"), /L-1-twin/);
  assert.equal(fs.existsSync(`${lane.worktree}-twin`), false);
};
const assertRow = (row, outcome, reason) => {
  assert.equal(row.outcome, outcome, `${row.pin}: ${row.reason}`);
  if (reason) assert.match(row.reason, reason);
};

async function runUntouched(lane, edits, options = {}) {
  dirty(lane);
  const before = [stateOf(lane.worktree), stateOf(lane.repo)];
  const rows = await runTwins({ ...lane, twins: lane.twins(edits), checks: CHECKS, pathEnv: PATH_ENV, checkTimeoutSec: 60, setupTimeoutSec: 60, ...options });
  assert.deepEqual([stateOf(lane.worktree), stateOf(lane.repo)], before);
  assertNoTwinWorktree(lane);
  return rows;
}

test("P-5.1 the lane is untouched when every twin is rejected", async () => {
  const steps = [];
  const rows = await runUntouched(makeLane(), { "P-1": WRONG, "P-2": [{ ...WRONG[0], after: "=> 41214;" }] }, { onStep: (step) => steps.push(step) });
  for (const row of rows) assertRow(row, "rejected");
  assert.equal(steps.filter((step) => step === "control").length, 1, "both twins share the first run of their check");
  assert.equal(rows[0].control_log, rows[1].control_log);
  assert.notEqual(rows[0].confirm_log, rows[1].confirm_log);
});

test("P-5.1 the lane is untouched when a check is killed by its time limit", async () => {
  const lane = makeLane({ body: 'if (four() !== 4) await new Promise((resolve) => setTimeout(resolve, 60000));' });
  const [row] = await runUntouched(lane, { "P-1": WRONG }, { checkTimeoutSec: 5 });
  assertRow(row, "unchecked", /timed out/);
});

test("P-5.1 the lane is untouched when a setup command fails, and every twin is unchecked with that reason", async () => {
  const rows = await runUntouched(makeLane(), { "P-1": WRONG, "P-2": WRONG }, { setup: ["echo made > built.txt", "exit 3"] });
  for (const row of rows) assertRow(row, "unchecked", /setup command `exit 3` exited 3/);
});

test("P-5.1 the lane is untouched when any step throws, and the same run without the throw rejects its twin", async () => {
  const inject = async (failing) => {
    const seen = [];
    const onStep = (step) => {
      seen.push(step);
      if (step === failing) throw new Error(`injected at ${step}`);
    };
    const [row] = await runUntouched(makeLane(), { "P-1": WRONG }, { setup: ["true"], onStep });
    return { seen, row };
  };
  const steps = ["create", "setup", "control", "apply", "check", "restore"];
  const [clean, ...failed] = await Promise.all([null, ...steps].map(inject));
  assertRow(clean.row, "rejected");
  assert.deepEqual([...new Set(clean.seen)].sort(), [...steps].sort());
  for (const [i, step] of steps.entries()) {
    assert.ok(failed[i].seen.includes(step), step);
    assertRow(failed[i].row, "unchecked", new RegExp(`injected at ${step}`));
    assert.deepEqual(failed[i].row.failed_tests, []);
  }
});

test("P-5.1 a check that deletes the twin worktree's .git file never makes git act on the checkout around it", async () => {
  const lane = makeLane({ body: 'if (process.cwd().endsWith("-twin")) fs.rmSync(".git", { force: true });' });
  const [row] = await runUntouched(lane, { "P-1": WRONG });
  assertRow(row, "rejected");
});

test("P-5.1 every run finds the ignored files as setup wrote them, although the check overwrites them", async () => {
  const lane = makeLane({ body: 'console.log("BUILT=" + fs.readFileSync("cache/built", "utf8"));\n  fs.writeFileSync("cache/built", "changed");' });
  const [row] = await runUntouched(lane, { "P-1": WRONG }, { setup: ["mkdir cache && printf by-setup > cache/built"] });
  assertRow(row, "rejected");
  for (const log of [row.control_log, row.log, row.confirm_log]) assert.match(fs.readFileSync(log, "utf8"), /BUILT=by-setup/);
});

function laneIterArgs(lane, { outDir, iter = "1", twins, qaDir = path.join(lane.root, "qa"), extra = [] }) {
  const file = (name, data) => {
    const p = path.join(lane.root, name);
    fs.writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
    return p;
  };
  return [path.join(TRACKER_ROOT, "bin", "lane-iter.mjs"), "--repo", lane.repo, "--worktree", lane.worktree, "--branch", "lane", "--base", lane.headSha, "--iter", iter,
    "--path-env", PATH_ENV, "--hooks-dir", path.join(TRACKER_ROOT, "hooks", "no-push"), "--prompt-file", file("prompt.md", "do it"), "--checks-file", file("checks.json", CHECKS),
    "--twins-file", file("twins.json", { dir: lane.dir, twins }), "--qa-dir", qaDir, "--out-dir", outDir, ...extra];
}
const executorEnv = (executor) => cleanChildEnv({ SPEC_RALPH_EXECUTOR_CMD: executor });
function laneIter(lane, options) {
  const r = spawnSync(process.execPath, laneIterArgs(lane, options), { encoding: "utf8", env: executorEnv(options.executor ?? "true") });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(fs.readFileSync(path.join(options.outDir, "result.json"), "utf8"));
}
const poll = async (what, ready) => {
  for (const end = Date.now() + 60000; !ready(); await new Promise((resolve) => setTimeout(resolve, 50))) assert.ok(Date.now() < end, `timed out waiting for ${what}`);
};

test("P-5.2 a runner stopped during a twin's check leaves the lane clean, and the next iteration runs its twins past a leftover", async () => {
  const lane = makeLane({ body: 'if (four() !== 4 && fs.existsSync(process.env.HOME + "/hang")) { fs.writeFileSync(process.env.HOME + "/waiting", "x"); await new Promise((resolve) => setTimeout(resolve, 60000)); }' });
  const twins = lane.twins({ "P-1": WRONG });
  const waiting = path.join(T.home, "waiting");
  fs.writeFileSync(path.join(T.home, "hang"), "x");
  const child = spawn(process.execPath, laneIterArgs(lane, { outDir: path.join(lane.root, "i1"), twins }), { env: executorEnv("echo done > work.txt"), stdio: "ignore" });
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
  await poll("the twin's check", () => fs.existsSync(waiting));
  assert.equal(fs.existsSync(`${lane.worktree}-twin`), true);
  child.kill("SIGTERM");
  assert.equal(await exited, 143);
  assert.equal(sh(lane.worktree, "status", "--porcelain"), "");
  assert.equal(sh(lane.worktree, "symbolic-ref", "--short", "HEAD"), "lane");
  assert.equal(sh(lane.worktree, "show", "HEAD:work.txt"), "done");
  assert.equal(fs.readFileSync(path.join(lane.worktree, "src", "calc.mjs"), "utf8"), CALC);
  assertNoTwinWorktree(lane);

  fs.rmSync(path.join(T.home, "hang"));
  sh(lane.repo, "worktree", "add", "-q", "--detach", `${lane.worktree}-twin`);
  fs.writeFileSync(path.join(`${lane.worktree}-twin`, "junk"), "left behind");
  const next = laneIter(lane, { outDir: path.join(lane.root, "i2"), iter: "2", twins });
  assertRow(next.twins[0], "rejected");
  assertNoTwinWorktree(lane);
});

test("P-5.3 neither the wrong value nor a twin file is in the lane branch's history", () => {
  const lane = makeLane();
  const result = laneIter(lane, { outDir: path.join(lane.root, "i1"), twins: lane.twins({ "P-1": WRONG }), executor: "echo done > work.txt" });
  assertRow(result.twins[0], "rejected");
  const history = sh(lane.repo, "log", "-p", "lane");
  assert.match(history, /work\.txt/);
  assert.doesNotMatch(history, /41213|P-1\.json|"edits"/);
});

test("P-5.4 the lane's checks do not depend on its twins, and a twin's receipt stays out of the lane's QA directory", () => {
  const lane = makeLane({ body: "fs.writeFileSync(`${process.env.SPEC_RALPH_QA_DIR}/receipt-${four()}.txt`, `${four()}`);" });
  const outDir = path.join(lane.root, "out");
  const qaDir = path.join(lane.root, "qa");
  const iterate = (edits) => laneIter(lane, { outDir, qaDir, twins: lane.twins({ "P-1": edits }), extra: ["--checks-only", "1", "--expect-head", lane.headSha] });
  const rejected = iterate(WRONG);
  assert.deepEqual(fs.readdirSync(qaDir), ["receipt-4.txt"]);
  assert.deepEqual(fs.readdirSync(path.join(outDir, "twin-runs", "qa")).sort(), ["receipt-4.txt", "receipt-41213.txt"]);
  const accepted = iterate(UNNOTICED);
  assertRow(rejected.twins[0], "rejected");
  assertRow(accepted.twins[0], "accepted");
  assert.equal(rejected.all_passed, true);
  assert.equal(accepted.all_passed, true);
  assert.deepEqual(accepted.checks, rejected.checks);
});
