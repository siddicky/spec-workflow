#!/usr/bin/env node
/**
 * Changes a guard's model by fixed rules, one small change at a time, and shows which changes neither the guard's checks nor the
 * logs of the real code notice. It runs the repo's own code once for the logs. The result goes to `<specs dir>/<slug>.mutation/<KI>/`,
 * as `<id>.json` and `<id>.runs.jsonl`; the guard, its conformance folder and the repo are only read.
 *
 *   node guard-mutate.mjs <specs dir> <slug> <KI> <model dir> --commit <40-hex> [--repo <path>] [--jobs <1 to 8>]
 *                         [--review <id> --author <model> --go "<the operator's words>"]
 *
 * The arguments are those of guard-replay.mjs; --jobs is how many changes are judged at the same time, by default 4. A line is
 * printed for every change that is open or timed out.
 *
 * With --review nothing is changed or run. One paid, read-only call asks Codex about the open and timed-out changes of the result
 * `<id>`, and `<id>.review.json` keeps the operator's words and the answer. A result gets one call, also when it fails. --author is
 * the model that wrote the guard. Each change that the answer settles is printed too, with its evidence and reason. Without
 * --review no model is called.
 *
 * The last line and the exit code say the same:
 *   0  complete: <the number of every outcome>
 *   1  open: <the number of every outcome>
 *   2  no result: <reason>, and nothing was written but the review, without an answer, when its call had begun
 *   3  refused: <reason>, on stderr: the driver was not started, no model was called and nothing was written
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { Refusal, oneLine, orRefuse, readConfig, readRequest, refuse, takeDigests } from "./guard-replay.mjs";
import { compareModels, selfCheck, touchesRule } from "./model-compare.mjs";
import { judgeChange, judgeOriginal, withCopies } from "./mutation-judge.mjs";
import { UNSETTLED, addMutation, changesOf, decideMutation, lineOfDecision, mutationFolder } from "./mutation-results.mjs";
import { NEW_RUN_NEEDED, removeTemporary, reviewChanges } from "./mutation-review.mjs";
import { runDriver } from "./replay-driver.mjs";
import { REPO_VARIABLES, differingParts, modelAndCode } from "./replay-results.mjs";
import { modelShape, readModel } from "./replay-trace.mjs";
import { driverFilesOf } from "./replay-verdict.mjs";

const USAGE = "usage: guard-mutate.mjs <specs dir> <slug> <KI> <model dir> --commit <40-hex> [--repo <path>] [--jobs <1 to 8>] [--review <id> --author <model> --go \"<the operator's words>\"]";
const EXIT = { complete: 0, open: 1, noResult: 2, refused: 3 };
const END_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

const FIRST_OPTION = 4;
const OWN_OPTIONS = ["--jobs", "--review", "--author", "--go"];
const DEFAULT_JOBS = 4;
const TIMES_THE_ORIGINAL = 5;
const LEAST_LIMIT_SEC = 60;
/** What a person reads by hand: what is not settled, and what only the reason of a reviewer settles. */
const SHOWN = [...UNSETTLED, "harmless, reviewed"];

const SELF = fileURLToPath(import.meta.url);
const JUDGE = "--judge";

class NoResult extends Error {}
const noResult = (why) => { throw new NoResult(why); };

/** How many whole seconds each run of the checker may take, from how long the same run took on the unchanged model. */
export const limitsOf = (checks) =>
  Object.fromEntries(checks.map(({ run, seconds }) => [run, Math.ceil(Math.max(LEAST_LIMIT_SEC, TIMES_THE_ORIGINAL * seconds))]));

function describeDifference({ config, only, step, after }) {
  const before = after.length ? `, after ${after.join("; ")}` : "";
  return `${config}: only the ${only} model can take ${step}${before}`;
}

/** Judges one change with the guard's own checks, and with the comparison when none of them decides. */
function judgeAndCompare({ modelDir, change, runs, view, limitSec }) {
  const answer = judgeChange({ modelDir, change, runs, view, limitSec: limitSec.checks });
  if (answer.outcome !== "undecided") return answer;

  const compared = withCopies([{ modelDir }, { modelDir, change }], ([original, changed]) =>
    compareModels({ original, changed, view, limitSec: limitSec.comparison }));
  const open = (detail, by = "comparison") => ({ outcome: "open", by, detail });
  if (compared.answer === "different") return open(describeDifference(compared));
  if (compared.answer !== "same") return open(`comparison: ${compared.reason}`, compared.checkerFailed ? "checker" : "comparison");
  if (touchesRule(modelDir, change)) return open("both models allow the same steps, but a rule or the witness reads what was changed");
  return { outcome: "equivalent", by: "comparison", detail: "both models allow the same steps under every configuration" };
}

function withItsChecks(ask) {
  const checks = [];
  const isExpected = ask((check) => checks.push(check));
  return { isExpected, checks };
}

const TASKS = {
  original: (options) => withItsChecks((onRun) => judgeOriginal({ ...options, onRun })),
  selfCheck: ({ modelDir, view, limitSec }) => withItsChecks((onRun) => selfCheck(modelDir, { view, limitSec, onRun })),
  change: judgeAndCompare,
};

/** The other side of `inOwnProcess`: does the one task it is sent and answers. */
function serve() {
  process.once("message", ({ task, ...options }) => {
    let answer;
    try {
      answer = TASKS[task](options);
    } catch (err) {
      answer = { failure: oneLine(err.message) };
    }
    process.send(answer, () => process.disconnect());
  });
}

/** What has to be gone when this command ends, however it ends. Without a `place` nothing can be judged. */
const held = { place: null, judges: new Set(), reviewer: null };

function expectPlace() {
  if (held.place === null) throw new Error("the command is about to end");
}

function endJudge(judge) {
  try {
    process.kill(-judge.pid, "SIGKILL");
  } catch (err) {
    if (!["ESRCH", "EPERM"].includes(err.code)) throw err;
  }
}

function letGo() {
  const { place, judges } = held;
  Object.assign(held, { place: null, judges: new Set() });
  for (const judge of judges) endJudge(judge);
  held.reviewer?.kill("SIGTERM");
  if (place !== null) removeTemporary(place);
}

/**
 * Does one of `TASKS` in a process group and a folder for temporary files of its own, because the checker is waited for without
 * looking at signals and the comparison may need more memory than there is. Resolves to the answer, or to `{failure}`.
 */
async function inOwnProcess(task, options) {
  expectPlace();
  const folder = fs.mkdtempSync(path.join(held.place, "judge-"));
  const judge = fork(SELF, [JUDGE], { detached: true, env: { ...process.env, TMPDIR: folder }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  if (judge.pid !== undefined) held.judges.add(judge);
  let answer;
  let problem;
  judge.on("message", (message) => { answer = message; });
  const ended = Promise.all([once(judge, "exit"), once(judge, "disconnect")]).catch((err) => { problem = err.message; });
  judge.send({ task, ...options }, () => {});
  await ended;
  expectPlace();
  if (held.judges.delete(judge)) endJudge(judge);
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10 });
  return answer ?? { failure: `the process that judges ended early: ${oneLine(problem ?? judge.signalCode ?? `exit ${judge.exitCode}`)}` };
}

function takeOptions(argv) {
  const own = {};
  const others = argv.slice(0, FIRST_OPTION);
  for (let at = FIRST_OPTION; at < argv.length; at += 2) {
    const [name, value = ""] = argv.slice(at, at + 2);
    if (OWN_OPTIONS.includes(name) && !Object.hasOwn(own, name)) own[name] = value;
    else others.push(...argv.slice(at, at + 2));
  }
  return { own, others };
}

function readJobs(count = String(DEFAULT_JOBS)) {
  return /^[1-8]$/.test(count) ? Number(count) : refuse(`--jobs is not a number from 1 to 8: ${count || "there is none"}`);
}

function readReview({ "--review": id, "--author": author, "--go": go }) {
  if (id !== undefined) return { id, author, go };
  return author === undefined && go === undefined ? null : refuse("--author and --go belong to a --review");
}

/** Copies the model as it is now, so that every change is made to what the digests stand for. */
function copyModel(modelDir) {
  return orRefuse(() => withCopies([{ modelDir }], ([checked]) => {
    held.place = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-mutate-")));
    const copy = path.join(held.place, "model");
    fs.cpSync(checked, copy, { recursive: true });
    return copy;
  }));
}

function readStart(argv) {
  const { own, others } = takeOptions(argv);
  const [jobs, review] = [readJobs(own["--jobs"]), readReview(own)];
  const [, slug, id] = argv;
  if (slug === "guard-integrity" && id === "KI-69") refuse("KI-69 of guard-integrity is compared with the code by a harness of its own, which makes no logs");
  const request = readRequest(others, USAGE);
  const modelDir = copyModel(request.modelDir);
  const digests = takeDigests({ ...request, modelDir });
  const { state, text } = modelAndCode({ ...request, digests });
  if (state !== "agrees") refuse(`the model has to agree with the code first: ${text}`);
  return { request, jobs, review, modelDir, digests, config: readConfig(request.folder) };
}

async function driveOnce({ repo, commit, folder }, config) {
  const { runs, reason } = await runDriver({ repo, commit, driverFiles: driverFilesOf(folder), config, runs: config.runs });
  return reason === undefined ? runs : noResult(`the logs could not be made: ${reason}`);
}

/** Does a check that has to come out as expected, and returns the limits that follow from it. */
async function expectOf(what, task, options) {
  const { isExpected, checks, failure } = await inOwnProcess(task, options);
  if (isExpected === true) return limitsOf(checks);
  const { run, detail } = checks?.at(-1) ?? {};
  return noResult(`${what}: ${failure ?? `${run}: ${detail}`}`);
}

/** Whether an answer may come from a checker that failed only because others ran beside it. */
const needsSecondAnswer = ({ outcome, by }) => outcome === "not judged" || (outcome === "open" && by === "checker");

async function judgeAll(changes, jobs, options) {
  const judgeOne = async (change) => {
    const { failure, ...answer } = await inOwnProcess("change", { ...options, change });
    return failure === undefined ? answer : { outcome: "open", by: "checker", detail: failure };
  };
  const answers = [];
  const waiting = changes.entries();
  await Promise.all(Array.from({ length: jobs }, async () => {
    for (const [n, change] of waiting) answers[n] = await judgeOne(change);
  }));
  for (const [n, change] of changes.entries()) if (needsSecondAnswer(answers[n])) answers[n] = await judgeOne(change);
  return changes.map(({ file, id, line, before, after }, n) => ({ file, id, line, before, after, ...answers[n] }));
}

/** How often each action of the model was refused in the logs, also one that changes nothing. */
function countRefusals(modelDir, runs) {
  const { actions, idle } = modelShape(readModel(modelDir), fs.readFileSync(path.join(modelDir, "Normal.cfg"), "utf8"));
  const refused = runs.flat().filter((line) => line.refused).map(({ action }) => action);
  return Object.fromEntries([...actions, ...idle].map((name) => [name, refused.filter((action) => action === name).length]));
}

function store({ specsDir, slug, id, repo, commit }, { digests, runs, refused, changes }) {
  const folder = mutationFolder(specsDir, slug, id);
  try {
    const result = { date: new Date().toISOString(), repo, commit, digests, refused, number_of_changes: changes.length, changes };
    console.log(`mutation: ${path.join(folder, `${addMutation(folder, result, runs)}.json`)}`);
  } catch (err) {
    noResult(`the result could not be written: ${err.message}`);
  }
}

const withoutBreaks = (text) => text.replace(/[\p{Cc}\u2028\u2029]/gu, " ");

const describeChange = ({ file, line, before, after, outcome, detail }) =>
  `${outcome}: ${file}:${line}: "${withoutBreaks(before)}" changed to "${withoutBreaks(after)}": ${oneLine(detail)}`;

function conclude(changes, decision) {
  for (const change of changes) if (SHOWN.includes(change.outcome)) console.log(describeChange(change));
  console.log(lineOfDecision(decision));
  return decision.isComplete ? EXIT.complete : EXIT.open;
}

async function review({ request, review: { id, author, go }, modelDir, digests }) {
  const folder = mutationFolder(request.specsDir, request.slug, request.id);
  const onStart = (reviewer) => { held.reviewer = reviewer; };
  const { file, changes, problem } = await reviewChanges({ folder, id, author, go, request, modelDir, digests, temporaryDir: held.place, onStart });
  console.log(`review: ${file}`);
  if (problem !== null) console.log(`${problem}; every change stays open, and ${NEW_RUN_NEEDED}`);
  return conclude(changes, decideMutation(changes));
}

async function mutate({ request, jobs, modelDir, digests, config }) {
  const { view } = config;
  const runs = await driveOnce(request, config);

  const original = { modelDir, runs, view };
  const checks = await expectOf("the unchanged model does not give its known results", "original", original);
  const comparison = await expectOf("the comparison does not tell a changed model from the unchanged one", "selfCheck", { modelDir, view, limitSec: checks.rule });

  const changes = changesOf(modelDir, view);
  console.log(`${changes.length} changes, ${jobs} at a time`);
  const judged = await judgeAll(changes, jobs, { ...original, limitSec: { checks, comparison } });

  await expectOf("the unchanged model does not give its known results at the end", "original", { ...original, limitSec: checks });
  const changed = differingParts(digests, takeDigests(request));
  if (changed.length) noResult(`${changed.join(", ")} changed during the run`);

  const decision = decideMutation(judged);
  store(request, { digests, runs, refused: countRefusals(modelDir, runs), changes: judged });
  return conclude(judged, decision);
}

function endWithout(reason) {
  console.log(`no result: ${oneLine(reason)}${held.reviewer === null ? "" : `; ${NEW_RUN_NEEDED}`}`);
  return EXIT.noResult;
}

const failed = (err) => endWithout(err instanceof NoResult ? err.message : `the run failed: ${err?.message ?? err}`);

function refusal(err) {
  console.error(`refused: ${oneLine(err.message)}`);
  return EXIT.refused;
}

/** Resolves when all that was printed to the stream is written out, or when it has no reader any more. */
const writtenOut = (stream) => new Promise((resolve) => {
  stream.once("error", resolve);
  stream.write("", () => resolve());
});

let isEnding = false;

/** Ends the command with what `finish` prints and returns, when it does not end already. What still runs is ended first. */
async function end(finish) {
  if (isEnding) return;
  isEnding = true;
  process.exitCode = finish();
  letGo();
  await Promise.all([process.stdout, process.stderr].map(writtenOut));
  process.exit();
}

async function main(argv) {
  for (const name of REPO_VARIABLES) delete process.env[name];
  process.on("exit", letGo);
  process.on("uncaughtException", (err) => end(() => failed(err)));
  let signals = 0;
  for (const signal of END_SIGNALS) {
    process.on(signal, () => {
      signals += 1;
      if (signals > 1) process.exit();
      end(() => endWithout(`the command was stopped by ${signal}`));
    });
  }
  try {
    const start = readStart(argv);
    const code = await (start.review === null ? mutate(start) : review(start));
    await end(() => code);
  } catch (err) {
    await end(() => (err instanceof Refusal ? refusal(err) : failed(err)));
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF)) {
  if (process.argv[2] === JUDGE && process.send) serve();
  else await main(process.argv.slice(2));
}
