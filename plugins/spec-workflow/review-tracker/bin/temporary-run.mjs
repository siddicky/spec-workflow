#!/usr/bin/env node
// temporary-run: runs a reviewer's stored test by itself, as the harness does, on a commit or in the worktree it is called from.
//
//   temporary-run.mjs <tracker.json> <task>/<id> --commit <sha>   in a throwaway worktree of that commit, after the setup commands
//   temporary-run.mjs <tracker.json> <task>/<id> --here           in the current worktree, where the file is taken out again afterwards
//
// stdout is one JSON line: {test, commit, sha256, cmd, exit, passed, reason?}. stderr has what the command printed.
// Exit: 0 the test passed, 1 it did not, 2 it was not run.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FAILED_ON_REVIEW, changedPathList, git, headSha, readJson, stopOnSignals, storedTestRow, untrackedIn, writeChangedFiles } from "./lane-iter.mjs";
import { checkPassed, environmentReceipt } from "./check-delta.mjs";
import { withThrowawayWorktree } from "./twin-run.mjs";
import { loadRecipe } from "../server/environment.mjs";
import { SETUP_TIMEOUT_SEC } from "../server/orbstack.mjs";
import { takeOut } from "../server/temporary-tests.mjs";

const USAGE = "usage: temporary-run.mjs <tracker.json> <task>/<id> --commit <sha> | --here";

/** What failed on the reviewed commit: the tracker has it once a try of the lane is recorded, and until then the running try. */
function failedOnReviewOf(state, taskId, { id, verified_on }) {
  if (verified_on) return verified_on.failed_tests;
  const file = path.join(state.lanes.findLast(({ task_id }) => task_id === taskId)?.out_dir ?? "", FAILED_ON_REVIEW);
  return fs.existsSync(file) ? readJson(file, "names of the tests that failed on the reviewed commit")[id] : undefined;
}

function storedTest(state, name) {
  const [taskId, id] = name.split("/");
  const test = state.tasks.find((task) => task.id === taskId)?.repros?.find((rep) => rep.id === id);
  if (!test) throw new Error(`the run has no stored test ${name}`);
  const cmd = state.repos ? `SR_REPO=${test.repo} ${test.cmd}` : test.cmd;
  return { ...test, cmd, failed_tests: failedOnReviewOf(state, taskId, test) };
}

function repoOf(state, { repo }) {
  const own = state.repos ? state.repos[repo] : { ...state, path: state.repo };
  return { path: own.path, base: own.base_sha, setup: own.setup_cmds ?? [], secretFiles: [...new Set([...(own.secret_files ?? []), ...(loadRecipe(own.path).secret_files ?? [])])] };
}

async function run(tracker, name, mode, revision) {
  if (!(mode === "--here" && revision === undefined) && !(mode === "--commit" && revision)) throw new Error(USAGE);
  const state = readJson(tracker, "tracker file");
  const test = storedTest(state, name);
  const repo = repoOf(state, test);
  const here = mode === "--here" ? git(process.cwd(), ["rev-parse", "--show-toplevel"]).out : null;
  const commit = here ? headSha(here) : git(repo.path, ["rev-parse", "--verify", `${revision}^{commit}`]).out;
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "temporary-run-"));
  const log = path.join(runDir, "test.log");
  const stateDir = path.dirname(path.resolve(tracker));
  const extraEnv = {
    PYTHONDONTWRITEBYTECODE: "1",
    SPEC_RALPH_CHANGED_FILES: writeChangedFiles(path.join(runDir, "changed-files.txt"), changedPathList(repo.path, repo.base, commit)),
    ...(state.repos && { SPEC_RALPH_WS: path.join(stateDir, "worktrees", "_merge") }),
  };
  stopOnSignals(here ? () => takeOut(here, [test]) : () => {}, async () => {});
  const runIn = (dir) => storedTestRow({}, test, commit, { dir, log, ...(here ? { tracked: null } : { untracked: untrackedIn(dir) }), environment: environmentReceipt(dir, state.path_env, repo.setup), pathEnv: state.path_env, extraEnv, timeoutSec: state.check_timeout_sec, identify: () => undefined });
  const inThrowaway = () => withThrowawayWorktree({
    repo: repo.path, worktree: path.join(stateDir, "worktrees", `temporary-run-${process.pid}`), suffix: "commit", holds: `commit ${commit}`, headSha: commit,
    setup: repo.setup, secretFiles: repo.secretFiles, pathEnv: state.path_env, extraEnv, setupTimeoutSec: SETUP_TIMEOUT_SEC, runDir, onStep: () => {},
  }, async (tree) => {
    await tree.ready();
    return runIn(tree.dir);
  });
  try {
    const row = await (here ? runIn(here) : inThrowaway());
    if (row.log) process.stderr.write(fs.readFileSync(log));
    const passed = checkPassed(row);
    process.stdout.write(`${JSON.stringify({ test: name, commit, sha256: test.content_sha256, cmd: test.cmd, exit: row.log ? row.exit : null, passed, reason: row.acceptance_reason })}\n`);
    return passed ? 0 : 1;
  } finally {
    fs.rmSync(runDir, { recursive: true });
  }
}

const [tracker, name = "", mode, revision] = process.argv.slice(2);
try {
  process.exitCode = await run(tracker, name, mode, revision);
} catch (e) {
  process.stderr.write(`temporary-run: ${e.message}\n`);
  process.exitCode = 2;
}
