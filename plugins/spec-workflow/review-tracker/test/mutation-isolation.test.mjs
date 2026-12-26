import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { TRACKER_ROOT, cleanChildEnv, initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { runMutations } from "../bin/mutation-run.mjs";

const T = setupTestEnv("rt-mutation-isolation-");
after(T.cleanup);

const PATH_ENV = [path.dirname(process.execPath), process.env.PATH].join(path.delimiter);
const CHECK = "node --test test/calc.test.mjs";
const CHECKS = [{ ac: "AC-1", cmd: CHECK, check_kind: "behavioral_test" }];
const CALC = "export const small = (a, b) => a < b;\nexport const loud = () => false;\n";
const CHANGED_LINES = ["export const small = (a, b) => a <= b;", "export const loud = () => true;"];
const NOTICES_SMALL = 'test("equal is not small", () => assert.equal(small(2, 2), false));';
const NOTICES_NOTHING = 'test("small", () => assert.ok(small(1, 2)));';
const testFile = (...body) => `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { small, loud } from "../src/calc.mjs";
${body.join("\n")}
`;

const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: cleanChildEnv() });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trimEnd();
};

let laneNo = 0;
// A repo whose lane worktree lies inside the checkout, as in a build; the lane's own commit adds src/calc.mjs.
function makeLane(...body) {
  const root = path.join(T.root, `case-${++laneNo}`);
  const repo = initGitRepo(path.join(root, "repo"), { "test/calc.test.mjs": testFile(...body), "notes.txt": "committed\n", ".gitignore": "cache/\n.spec-ralph/\n" });
  const base = repo.head();
  const worktree = path.join(repo.dir, ".spec-ralph", "worktrees", "L-1");
  repo.git("worktree", "add", "-q", "-b", "lane", worktree);
  fs.mkdirSync(path.join(worktree, "src"));
  fs.writeFileSync(path.join(worktree, "src", "calc.mjs"), CALC);
  git(worktree, "add", "-A");
  git(worktree, "commit", "-qm", "the step");
  return { root, repo: repo.dir, worktree, base, headSha: git(worktree, "rev-parse", "HEAD"), outDir: path.join(root, "out") };
}

function makeDirty(lane) {
  fs.writeFileSync(path.join(lane.worktree, "notes.txt"), "not committed yet\n");
  fs.writeFileSync(path.join(lane.worktree, "draft.txt"), "untracked\n");
  fs.mkdirSync(path.join(lane.worktree, "cache"));
  fs.writeFileSync(path.join(lane.worktree, "cache", "built"), "ignored\n");
}
const filesOf = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  .map((entry) => path.join(entry.parentPath, entry.name)).sort().map((file) => [path.relative(dir, file), fs.readFileSync(file).toString("base64")]);
const stateOf = (lane) => ({
  branch: git(lane.worktree, "symbolic-ref", "HEAD"),
  head: git(lane.worktree, "rev-parse", "HEAD"),
  status: git(lane.worktree, "status", "--porcelain", "--ignored"),
  repoStatus: git(lane.repo, "status", "--porcelain"),
  files: filesOf(lane.worktree),
  worktrees: git(lane.repo, "worktree", "list", "--porcelain"),
  folders: fs.readdirSync(path.dirname(lane.worktree)),
});
const outcomes = ({ rows }) => Object.fromEntries(rows.map(({ after: line, outcome }) => [line, outcome]));

async function mutateUntouched(lane, options = {}) {
  makeDirty(lane);
  const before = stateOf(lane);
  const result = await runMutations({ ...lane, checks: CHECKS, pathEnv: PATH_ENV, checkTimeoutSec: 60, setupTimeoutSec: 60, ...options });
  assert.deepEqual(stateOf(lane), before);
  assert.deepEqual(before.folders, ["L-1"]);
  for (const row of result.rows ?? []) assert.ok(row.outcome !== "caught" || row.failed_tests.length > 0, row.reason);
  return result;
}

test("P-6.1 the change is made in a folder of its own, while the lane's file keeps its bytes", async () => {
  const seen = path.join(T.root, "seen.jsonl");
  const lane = makeLane(NOTICES_SMALL, `if (small(2, 2)) fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ cwd: process.cwd(),
  own: fs.readFileSync("src/calc.mjs", "utf8"), lane: fs.readFileSync(process.cwd().replace(/-mutation$/, "") + "/src/calc.mjs", "utf8") }) + "\\n");`);
  const result = await mutateUntouched(lane);
  assert.deepEqual(outcomes(result), { [CHANGED_LINES[0]]: "caught", [CHANGED_LINES[1]]: "survived" });
  const [look, ...more] = fs.readFileSync(seen, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(more, []);
  assert.deepEqual(look, { cwd: `${lane.worktree}-mutation`, own: CALC.replace("a < b", "a <= b"), lane: CALC });
});

test("P-6.1 the lane is untouched when a check crashes on changed code", async () => {
  const result = await mutateUntouched(makeLane(NOTICES_NOTHING, 'if (small(2, 2)) { fs.rmSync(".git"); fs.rmSync("src", { recursive: true }); process.kill(process.ppid, "SIGKILL"); }'));
  assert.deepEqual(outcomes(result), { [CHANGED_LINES[0]]: "did not load", [CHANGED_LINES[1]]: "survived" });
});

test("P-6.1 the lane is untouched when a write to the worktree fails halfway, and the next change is judged as usual", async (t) => {
  const lane = makeLane(NOTICES_SMALL, 'test("quiet", () => assert.equal(loud(), false));');
  const write = fs.writeFileSync;
  let failed = 0;
  t.mock.method(fs, "writeFileSync", (file, data, ...rest) => {
    if (String(file) !== path.join(`${lane.worktree}-mutation`, "src", "calc.mjs") || failed++) return write(file, data, ...rest);
    write(file, data.slice(0, 20), ...rest);
    throw new Error("ENOSPC: no space left on device");
  });
  const { rows } = await mutateUntouched(lane);
  assert.deepEqual(rows.map(({ outcome }) => outcome), ["did not load", "caught"]);
  assert.match(rows[0].reason, /ENOSPC/);
});

test("P-6.1 the lane is untouched whichever step fails, and no change is caught by the failure", async () => {
  const failAt = async (failing) => {
    const seen = [];
    const onStep = (step) => {
      seen.push(step);
      if (step === failing) throw new Error(`injected at ${step}`);
    };
    const result = await mutateUntouched(makeLane(NOTICES_SMALL), { setup: ["true"], onStep });
    assert.ok(seen.includes(failing), failing);
    return result;
  };
  const [create, setup, control, apply, check, restore] = await Promise.all(["create", "setup", "control", "apply", "check", "restore"].map(failAt));
  for (const { ran, why } of [create, setup, control]) {
    assert.equal(ran, false);
    assert.match(why, /injected at/);
  }
  for (const { rows } of [apply, check]) assert.deepEqual(rows.map(({ outcome }) => outcome), ["did not load", "did not load"]);
  assert.match(restore.unproven, /injected at restore/);
  assert.equal(restore.rows.length, 2);
  assert.ok(restore.rows.every(({ outcome }) => outcome !== "caught"));
});

const poll = async (what, ready) => {
  for (const end = Date.now() + 60000; !ready(); await new Promise((resolve) => setTimeout(resolve, 50))) assert.ok(Date.now() < end, `timed out waiting for ${what}`);
};
function laneIterArgs(lane, { outDir = lane.outDir, mutation = { base: lane.base }, twins, extra = [] }) {
  const file = (name, data) => {
    const p = path.join(lane.root, name);
    fs.writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
    return p;
  };
  return [path.join(TRACKER_ROOT, "bin", "lane-iter.mjs"), "--repo", lane.repo, "--worktree", lane.worktree, "--branch", "lane", "--base", lane.base, "--iter", "1",
    "--path-env", PATH_ENV, "--hooks-dir", path.join(TRACKER_ROOT, "hooks", "no-push"), "--prompt-file", file("prompt.md", "do it"), "--checks-file", file("checks.json", CHECKS),
    "--qa-dir", path.join(lane.root, "qa"), "--out-dir", outDir, ...(mutation ? ["--mutation-file", file("mutation.json", mutation)] : []),
    ...(twins ? ["--twins-file", file("twins.json", twins)] : []), ...extra];
}
const executorEnv = (executor) => cleanChildEnv({ SPEC_RALPH_EXECUTOR_CMD: executor });
function laneIter(lane, { executor = "true", ...options } = {}) {
  const r = spawnSync(process.execPath, laneIterArgs(lane, options), { encoding: "utf8", env: executorEnv(executor) });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(fs.readFileSync(path.join(options.outDir ?? lane.outDir, "result.json"), "utf8"));
}

test("P-6.1 a runner stopped in the middle of a change leaves the lane as it was and no worktree", async () => {
  const waiting = path.join(T.root, "waiting");
  const lane = makeLane(NOTICES_NOTHING, `if (small(2, 2)) { fs.writeFileSync(${JSON.stringify(waiting)}, "x"); await new Promise((resolve) => setTimeout(resolve, 60000)); }`);
  fs.mkdirSync(path.join(lane.worktree, "cache"));
  fs.writeFileSync(path.join(lane.worktree, "cache", "built"), "ignored\n");
  const before = stateOf(lane);
  const child = spawn(process.execPath, laneIterArgs(lane, { extra: ["--checks-only", "1", "--expect-head", lane.headSha] }), { env: executorEnv("true"), stdio: "ignore" });
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
  await poll("the check on changed code", () => fs.existsSync(waiting));
  assert.equal(fs.existsSync(`${lane.worktree}-mutation`), true);
  child.kill("SIGTERM");
  assert.equal(await exited, 143);
  assert.deepEqual(stateOf(lane), before);
});

test("P-6.2 no commit of the lane or of the integration branch holds a changed line", () => {
  const lane = makeLane(NOTICES_SMALL);
  const result = laneIter(lane, { executor: "echo done > work.txt" });
  assert.equal(result.committed, true);
  assert.deepEqual(outcomes(result.mutation), { [CHANGED_LINES[0]]: "caught", [CHANGED_LINES[1]]: "survived" });
  git(lane.repo, "checkout", "-q", "-b", "integration");
  git(lane.repo, "merge", "-q", "--no-ff", "-m", "merge the lane", "lane");
  const commits = git(lane.repo, "rev-list", "--all", "--reflog").split("\n");
  assert.ok(commits.includes(result.head_sha));
  const commitsWith = (line) => spawnSync("git", ["-C", lane.repo, "grep", "-lF", "-e", line, ...commits], { encoding: "utf8", env: cleanChildEnv() }).stdout;
  assert.match(commitsWith(CALC.split("\n")[0]), /src\/calc\.mjs/);
  for (const line of CHANGED_LINES) assert.equal(commitsWith(line), "");
});

test("P-6.3 the lane's checks and twins are the same with and without the changes, and nothing of a changed run lies among them", () => {
  const lane = makeLane(NOTICES_NOTHING, "fs.writeFileSync(`${process.env.SPEC_RALPH_QA_DIR}/receipt-${small(2, 2)}-${loud()}.txt`, \"\");");
  const dir = path.join(lane.root, "twins");
  fs.mkdirSync(dir);
  const twinned = (after) => {
    fs.writeFileSync(path.join(dir, "P-1.json"), JSON.stringify({ edits: [{ file: "src/calc.mjs", before: "a < b", after }] }));
    return { dir, twins: [{ pin: "P-1", ac: "AC-1", cmd: CHECK, files: ["src"] }] };
  };
  const rerun = (options) => laneIter(lane, { extra: ["--checks-only", "1", "--expect-head", lane.headSha], ...options });
  const without = rerun({ mutation: null, twins: twinned("a > b") });
  const laneFiles = () => fs.readdirSync(lane.outDir).filter((name) => name !== "mutation-runs").sort();
  const filesWithout = laneFiles();
  const withChanges = rerun({ twins: twinned("a > b") });
  assert.equal(without.mutation, undefined);
  assert.deepEqual(outcomes(withChanges.mutation), Object.fromEntries(CHANGED_LINES.map((line) => [line, "survived"])));
  assert.equal(withChanges.all_passed, true);
  assert.equal(withChanges.twins[0].outcome, "rejected");
  for (const field of ["checks", "twins", "all_passed"]) assert.deepEqual(withChanges[field], without[field]);
  assert.deepEqual(laneFiles(), filesWithout);
  assert.deepEqual(fs.readdirSync(path.join(lane.root, "qa")), ["receipt-false-false.txt"]);
  assert.deepEqual([...new Set(fs.readdirSync(path.join(lane.outDir, "mutation-runs"), { recursive: true }).map((file) => path.basename(file)).filter((name) => /^receipt-.*\.txt$/.test(name)))].sort(), ["receipt-false-false.txt", "receipt-false-true.txt", "receipt-true-false.txt"]);

  const accepted = rerun({ twins: twinned("a <= b") });
  assert.equal(accepted.twins[0].outcome, "accepted");
  assert.equal(accepted.mutation, undefined);
});
