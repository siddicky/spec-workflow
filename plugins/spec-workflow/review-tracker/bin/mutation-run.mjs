// Small wrong changes: do the lane's checks notice them? The changes that the rules make on the step's own lines are written one at
// a time into a throwaway worktree at the lane's committed head, and only a test that passed on the unchanged code and fails with the
// change makes it `caught`. The lane's own worktree is never written.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { candidateChanges, runSelection } from "./mutation-select.mjs";
import { NoWorktree, blobAt, judgePatched, logOf, passedAgain, runProblem, runWithReport, whyNotPassed, withThrowawayWorktree } from "./twin-run.mjs";
import { launchIdentity, recordOf } from "../server/check-identity.mjs";
import { applyMutation } from "../server/mutation-rules.mjs";
import { twinRunner } from "../server/test-reports.mjs";

const TEST_KINDS = new Set(["behavioral_test", "regression_check", undefined]);
const OUTCOMES_BY_WEIGHT = ["caught", "timed out", "did not load", "survived"];
const MIN_LIMIT_SEC = 20;
const LIMIT_FACTOR = 4;
const MAX_FAILED_TESTS = 5;
const THE_CHANGE = "the change";
const NOT_AGAIN = "the checks do not pass again on the unchanged code";

/** The time limit of a check on changed code, when it took `tookSec` on the unchanged code and the lane allows `laneLimitSec`. */
export const limitOf = (tookSec, laneLimitSec) => Math.min(laneLimitSec, Math.max(MIN_LIMIT_SEC, LIMIT_FACTOR * tookSec));

/**
 * The claims in `file`, `{"claims": [{"file", "change", "reason"}]}`. A missing file has none; for one that cannot be read there is a `problem`.
 * @returns {{claims: {file: string, change: string, reason?: string}[], problem?: string}}
 */
export function readClaims(file) {
  if (!file) return { claims: [] };
  try {
    const { claims } = JSON.parse(fs.readFileSync(file, "utf8")) ?? {};
    if (!Array.isArray(claims)) throw new Error('it has no list "claims"');
    return { claims };
  } catch (e) {
    return e.code === "ENOENT" ? { claims: [] } : { claims: [], problem: `the claims file ${file} cannot be read: ${e.message}` };
  }
}

function checksToRun(checks) {
  const tests = checks.filter(({ check_kind, cmd }) => TEST_KINDS.has(check_kind) && twinRunner(cmd));
  return tests.filter(({ cmd }, i) => tests.findIndex((other) => other.cmd === cmd) === i);
}

function onlyAFileFailed(control, run) {
  const reported = new Set(run.tests.map(({ name }) => name));
  return run.fileFailures > 0 && run.tests.every(({ result }) => result !== "failed" && result !== "error")
    && control.tests.every(({ name }) => reported.has(name));
}

function verdictOf(control, run, whyNoPass) {
  if (run.timed_out) return { outcome: "timed out", reason: "it ran into its time limit twice" };
  const undecided = (reason) => ({ outcome: "did not load", reason });
  const problem = runProblem(run);
  if (problem) return undecided(problem);
  const { outcome, reason, newlyFailed } = judgePatched(control, run, THE_CHANGE);
  if (outcome === "rejected") return { outcome: "caught", newlyFailed };
  if (!whyNoPass) return { outcome: "survived" };
  const failed = run.tests.filter(({ result }) => result === "failed");
  if (failed.length && failed.every(({ file_failure }) => file_failure)) return undecided(`a test file did not load: ${failed[0].name}`);
  if (onlyAFileFailed(control, run)) return undecided("the runner reports that a test file failed, but none of its tests did");
  return undecided(outcome === "accepted" && run.exit === 0 ? whyNoPass : reason);
}

function claimOf(row, claims, confirmed) {
  const isSame = (claim) => claim?.file === row.file && claim.change === row.id;
  const known = confirmed.find((claim) => isSame(claim) && claim.replacement === row.replacement && claim.file_sha256 === row.file_sha256);
  if (known) return { ...known, confirmed: true };
  const claim = claims.find(isSame);
  return claim && { reason: claim.reason };
}

async function judgeChanges(tree, { lane, headSha, candidates, checks, claims, confirmed, testGlobs, pathEnv, setup, extraEnv, runDir, checkTimeoutSec, testLifecycle, ran, onStep }) {
  const originals = new Map();
  const originalOf = (file) => {
    if (!originals.has(file)) originals.set(file, Buffer.from(blobAt(lane, headSha, file), "latin1"));
    return originals.get(file);
  };
  const writeChange = ({ file, ...change }) => {
    const target = path.join(tree.dir, file);
    const original = originalOf(file);
    if (!fs.readFileSync(target).equals(original)) throw new Error(`${file} is checked out with another text than the commit has`);
    fs.writeFileSync(target, applyMutation(original.toString("utf8"), change));
  };
  const nameOf = ({ ac, cmd }) => (ac ? `${ac} \`${cmd}\`` : `\`${cmd}\``);
  let identityMs = 0;
  const nowWithoutIdentity = () => performance.now() - identityMs;
  const whyNoPassOf = (check, run) => whyNotPassed(check, run, { cwd: tree.dir, headSha, testGlobs });

  const runCheck = async (check, { logs, kind, timeoutSec, change }) => {
    const qaDir = path.join(logs, `${kind}-qa`);
    fs.mkdirSync(qaDir, { recursive: true });
    await tree.ready();
    onStep(change ? "apply" : "control");
    if (change) {
      writeChange(change);
      onStep("check");
    }
    const identify = testLifecycle ? (launch) => {
      const askedAt = performance.now();
      const identity = launchIdentity("mutation", setup)(launch);
      identityMs += performance.now() - askedAt;
      return identity;
    } : undefined;
    const startedAt = nowWithoutIdentity();
    const run = await runWithReport(check, { cwd: tree.dir, logs, kind, pathEnv, extraEnv: { ...extraEnv, SPEC_RALPH_QA_DIR: qaDir }, timeoutSec, timeoutsFail: true, identify });
    const took_sec = (nowWithoutIdentity() - startedAt) / 1000;
    const entry = recordOf(run);
    if (testLifecycle) ran.push({ cmd: check.cmd, ...entry });
    return { ...run, took_sec, entry };
  };

  const runsOnUnchangedCode = async (folder) => {
    const runs = [];
    for (const [k, check] of checks.entries()) {
      const run = await runCheck(check, { logs: path.join(runDir, folder), kind: `check-${k + 1}`, timeoutSec: checkTimeoutSec });
      const problem = whyNoPassOf(check, run);
      if (problem) throw new Error(`the check ${nameOf(check)} does not pass on the unchanged code: ${problem}`);
      runs.push(run);
    }
    return runs;
  };

  const controls = await runsOnUnchangedCode("before");
  const limits = controls.map(({ took_sec }) => limitOf(took_sec, checkTimeoutSec));

  const judgeByCheck = async (k, change, logs, runs) => {
    const runWithin = async (kind, timeoutSec) => {
      const run = await runCheck(checks[k], { logs, kind, timeoutSec, change });
      runs.push({ ac: checks[k].ac, cmd: checks[k].cmd, limit_sec: timeoutSec, exit: run.exit, timed_out: run.timed_out, log: logOf(logs, kind), ...run.entry });
      return run;
    };
    try {
      const first = await runWithin(`check-${k + 1}`, limits[k]);
      const run = first.timed_out ? await runWithin(`check-${k + 1}-again`, 2 * limits[k]) : first;
      return verdictOf(controls[k], run, whyNoPassOf(checks[k], run));
    } catch (e) {
      if (e instanceof NoWorktree) throw e;
      tree.forget();
      return { outcome: "did not load", reason: e.message };
    }
  };

  const judged = [];
  const judge = async (change) => {
    const logs = path.join(runDir, `change-${judged.length + 1}`);
    const runs = [];
    const verdicts = [];
    for (const k of checks.keys()) {
      verdicts.push({ k, ...await judgeByCheck(k, change, logs, runs) });
      if (verdicts.at(-1).outcome === "caught") break;
    }
    const { k, outcome, reason, newlyFailed = [] } = OUTCOMES_BY_WEIGHT.map((each) => verdicts.find((verdict) => verdict.outcome === each)).find(Boolean);
    const names = newlyFailed.map(([name]) => name);
    const row = {
      outcome,
      reason: outcome === "survived" ? "every check passes with the change"
        : `${nameOf(checks[k])}: ${outcome === "caught" ? `a test passes on the unchanged code and fails with the change: ${names[0]}` : reason}`,
      failed_tests: names.slice(0, MAX_FAILED_TESTS),
      file_sha256: crypto.createHash("sha256").update(originalOf(change.file)).digest("hex"),
      runs,
    };
    judged.push({ row: { ...change, ...row }, k, newlyFailed });
    return row;
  };

  const select = async () => {
    try {
      return await runSelection({ candidates, judge, now: nowWithoutIdentity });
    } catch (e) {
      if (!(e instanceof NoWorktree)) throw e;
      return { not_run: candidates.length - judged.length, not_run_reason: e.message };
    }
  };
  const { not_run, not_run_reason } = await select();

  const whyUnproven = async () => {
    try {
      const again = await runsOnUnchangedCode("after");
      const lost = judged.find(({ k, newlyFailed }) => newlyFailed.length && !passedAgain(newlyFailed, again[k]).length);
      return lost ? `${NOT_AGAIN}: ${lost.row.failed_tests[0]} is not reported as passed` : null;
    } catch (e) {
      return `${NOT_AGAIN}: ${e.message}`;
    }
  };
  const unproven = await whyUnproven();

  const rows = judged.map(({ row }) => {
    if (row.outcome === "caught" && unproven) return { ...row, outcome: "unproven", reason: unproven };
    const claim = row.outcome === "survived" && claimOf(row, claims, confirmed);
    return claim ? { ...row, claim } : row;
  });
  return {
    ran: true,
    head_sha: headSha,
    checks: checks.map(({ ac, cmd }, k) => ({ ac, cmd, took_sec: controls[k].took_sec, limit_sec: limits[k], log: controls[k].log, ...controls[k].entry })),
    rows,
    not_run,
    not_run_reason,
    unproven,
    ...(testLifecycle && { runs: ran }),
  };
}

/**
 * Runs the lane's tests on small changes of the lines `<base>..<headSha>` added or changed, in `<worktree>-mutation`, and removes
 * that worktree again. It never throws: when nothing could be judged the result says why. Each run of a check gets an empty
 * SPEC_RALPH_QA_DIR of its own beside its log; `mutation-runs/qa` is the one of setup.
 * @param {object} o
 * @param {string} o.repo the main checkout, which holds the secret files
 * @param {string} o.worktree the lane's worktree (never written)
 * @param {string} o.base the commit the lane's own lines are counted from
 * @param {string} o.headSha the lane's committed head
 * @param {object[]} o.checks the lane's acceptance checks
 * @param {{file: string, change: string, reason?: string}[]} [o.claims] changes claimed as equivalent; `change` is a row's `id`
 * @param {{file: string, change: string, replacement: string, file_sha256: string}[]} [o.confirmed] claims that were confirmed; one
 *   counts only for the same file text and the same change
 * @param {boolean} [o.conflict] the lane resolves a merge conflict
 * @param {string[]} [o.setup] setup commands
 * @param {string[]} [o.secretFiles]
 * @param {string} o.pathEnv
 * @param {object} [o.extraEnv]
 * @param {string[]} [o.testGlobs] the run's extra test-path globs
 * @param {string} o.outDir the iteration's output directory
 * @param {number} o.checkTimeoutSec the lane's time limit for a check
 * @param {number} o.setupTimeoutSec
 * @param {boolean} [o.testLifecycle] the build has the test lifecycle on: `runs` lists every run of a check, whatever became of it
 * @param {(step: "create"|"setup"|"control"|"apply"|"check"|"restore") => void} [o.onStep] called before each step; a throw fails that step
 * @returns {Promise<{ran: false, why: string} | {ran: true, head_sha: string, checks: object[], rows: object[], not_run: number,
 *   not_run_reason: string|null, unproven: string|null}>} a row is a change of `candidateChanges` with `outcome` ("caught", "survived",
 *   "timed out", "did not load" or "unproven"), `reason`, `failed_tests`, `file_sha256`, `runs` and, beside `survived`, its `claim`.
 *   `unproven` says why no change counts as caught.
 */
export async function runMutations({ repo, worktree, base, headSha, checks, claims = [], confirmed = [], conflict = false, setup = [], secretFiles = [],
  pathEnv, extraEnv = {}, testGlobs = [], outDir, checkTimeoutSec, setupTimeoutSec, testLifecycle = false, onStep = () => {} }) {
  const ran = [];
  const none = (why) => ({ ran: false, why, ...(ran.length && { runs: ran }) });
  if (conflict) return none("the lane resolves a merge conflict");
  const lane = path.resolve(worktree);
  const runDir = path.join(path.resolve(outDir), "mutation-runs");
  const setupQaDir = path.join(runDir, "qa");
  try {
    const tests = checksToRun(checks);
    if (!tests.length) return none("no acceptance check is a test with a report that names its tests");
    const candidates = candidateChanges({ worktree: lane, base, head: headSha, checks, setup, testGlobs });
    if (!candidates.length) return none("no line that the step added or changed can be changed");
    fs.rmSync(runDir, { recursive: true, force: true });
    fs.mkdirSync(setupQaDir, { recursive: true });
    const treeOptions = { repo, worktree: lane, suffix: "mutation", holds: "changed code", headSha, setup, secretFiles, pathEnv,
      extraEnv: { ...extraEnv, SPEC_RALPH_QA_DIR: setupQaDir }, setupTimeoutSec, runDir, onStep };
    return await withThrowawayWorktree(treeOptions, (tree) =>
      judgeChanges(tree, { lane, headSha, candidates, checks: tests, claims, confirmed, testGlobs, pathEnv, setup, extraEnv, runDir, checkTimeoutSec, testLifecycle, ran, onStep }));
  } catch (e) {
    return none(e.message);
  }
}
