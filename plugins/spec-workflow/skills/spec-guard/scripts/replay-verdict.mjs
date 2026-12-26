/**
 * Decides whether a guard's model agrees with the real code: judges logged runs of the code, then shows with two controls that
 * the comparison can fail. It writes nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { readCoverage } from "./guard-maintain.mjs";
import { runDriver } from "./replay-driver.mjs";
import { judge, modelShape, pinnedChecker, readModel, ruleVariables } from "./replay-trace.mjs";

const DIFFERENT_RUNS_NEEDED = 100;
const VIEW_FILE = "replay.json";
const EDIT_FILE = "edit.json";
const RESULTS_FOLDER = "results";
const NOT_RUN = "not run";
const NO_VERDICT = "no verdict";

class NotEstablished extends Error {}
const notEstablished = (why) => { throw new NotEstablished(why); };

const isSet = (value) => Object.hasOwn(value, "$set");

/** A text that is equal for two logged values exactly when TLA+ holds them equal: sets have no order and no duplicates. */
function dataKey(value) {
  if (Array.isArray(value)) return `[${value.map(dataKey).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (isSet(value)) return `{"$set":[${[...new Set(value.$set.map(dataKey))].sort().join(",")}]}`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${dataKey(value[key])}`).join(",")}}`;
}

/** How many runs differ in the actions they asked for and their inputs. What the code did with them does not count. */
export const countDifferentRuns = (runs) => new Set(runs.map((run) => dataKey(run.map(({ action, inputs }) => [action, inputs])))).size;

const kindOf = (value) => (Array.isArray(value) ? "list" : typeof value !== "object" ? typeof value : isSet(value) ? "set" : "record");

function sameType(a, b) {
  const kind = kindOf(a);
  if (kind !== kindOf(b)) return false;
  if (kind === "list") return a.every((item, n) => n >= b.length || sameType(item, b[n]));
  if (kind === "set") return a.$set.every((one) => b.$set.every((other) => sameType(one, other)));
  if (kind === "record") return Object.keys(a).every((key) => !Object.hasOwn(b, key) || sameType(a[key], b[key]));
  return true;
}

/** Copies of a value with one boolean, number or string in it changed, the first one first. */
function* alterations(value) {
  const kind = kindOf(value);
  if (kind === "boolean") yield !value;
  else if (kind === "number") yield value + 1;
  else if (kind === "string") yield `${value}x`;
  else if (kind === "list") for (const [n, item] of value.entries()) for (const other of alterations(item)) yield value.with(n, other);
  else if (kind === "set") for (const $set of alterations(value.$set)) yield { $set };
  else for (const key of Object.keys(value)) for (const other of alterations(value[key])) yield { ...value, [key]: other };
}

/**
 * Runs with one value of `name` changed, on the first line whose value is the same as on the lines beside it, or on the first
 * line of all when there is none. A refused line keeps the values of the line before it in every model, so where that line or
 * the next one was refused there is a second run, changed on the first such line where both were taken.
 */
export function changedLogs(runs, name) {
  const valueOf = (line) => line.state[name];
  const keys = runs.map((run) => run.map((line) => dataKey(valueOf(line))));
  const steady = keys.flatMap((run, r) => run.flatMap((key, l) => (l > 0 && l < run.length - 1 && key === run[l - 1] && key === run[l + 1] ? [{ r, l }] : [])));
  const taken = steady.find(({ r, l }) => !runs[r][l].refused && !runs[r][l + 1].refused);
  const places = new Set([steady[0] ?? { r: 0, l: 0 }, ...(taken ? [taken] : [])]);
  return [...places].map(({ r, l }) => {
    const line = runs[r][l];
    const value = valueOf(line);
    const differs = (other) => dataKey(other) !== keys[r][l] && sameType(value, other);
    const other = runs.values().flatMap((run) => run.map(valueOf)).find(differs) ?? alterations(value).find(differs);
    if (other === undefined) notEstablished(`the logs show no value of ${name} that can be changed`);
    return runs[r].with(l, { ...line, state: { ...line.state, [name]: other } });
  });
}

/** The driver's own files in a conformance folder, relative to it: all but the view, the edit and the results. */
export function driverFilesOf(folder) {
  const names = fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)))
    .filter((name) => name !== VIEW_FILE && name !== EDIT_FILE && !name.startsWith(`${RESULTS_FOLDER}/`));
  return { folder, names: names.sort() };
}

function readShape(modelDir, view) {
  const cfg = fs.readFileSync(path.join(modelDir, "Normal.cfg"), "utf8");
  const model = readModel(modelDir);
  const shape = modelShape(model, cfg);
  const problems = [...model.problems, ...shape.problems];
  if (problems.length) notEstablished(`the model cannot be compared: ${problems.join("; ")}`);
  if (!Array.isArray(view)) notEstablished("the view is not a list of names");
  const missing = ruleVariables(model, cfg).filter((name) => !view.includes(name));
  if (missing.length) notEstablished(`the view leaves out ${missing.join(", ")}, which a rule reads`);
  return shape;
}

function readEdit(modelDir, folder) {
  const { coverage, absent, reason } = readCoverage(modelDir);
  if (absent) notEstablished("there is no Coverage.json, so no file may be edited");
  if (reason) notEstablished(reason);
  if (Object.keys(coverage.repos).length !== 1) notEstablished("Coverage.json names more than one repo");
  return { text: fs.readFileSync(path.join(folder, EDIT_FILE), "utf8"), covered: [...new Set(coverage.items.map((item) => item.path))] };
}

async function drive(request) {
  const { runs, reason } = await runDriver(request);
  if (reason !== undefined) notEstablished(reason);
  if (!Array.isArray(runs) || runs.length !== request.runs) notEstablished("the driver's runs are not the ones asked for");
  return runs;
}

/** The checker's answer per run: null for an accepted one, else the number of the line it rejects. */
function rejectedLines(modelDir, runs, view) {
  const { runs: verdicts, reason } = judge(modelDir, runs, view);
  if (reason !== undefined) notEstablished(reason);
  if (!Array.isArray(verdicts) || verdicts.length !== runs.length) notEstablished("the checker did not answer for every run");
  return verdicts.map(({ accepted, line }, r) => {
    if (accepted === true) return null;
    if (accepted !== false || !(Number.isInteger(line) && line >= 1 && line <= runs[r].length)) notEstablished(`the checker's answer for run ${r + 1} cannot be read`);
    return line;
  });
}

async function during(what, work) {
  try {
    return await work();
  } catch (err) {
    throw new NotEstablished(`${what}: ${err.message}`);
  }
}

function countActions(actions, runs) {
  const counts = new Map(actions.map((name) => [name, { taken: 0, refused: 0 }]));
  for (const { action, refused } of runs.flat()) if (counts.has(action)) counts.get(action)[refused ? "refused" : "taken"] += 1;
  return Object.fromEntries(counts);
}

function describeRejection(runs, { run, line }) {
  const { action, inputs, refused } = runs[run - 1][line - 1];
  const step = `${action} with ${JSON.stringify(inputs)}`;
  return `run ${run}, line ${line}: ${refused ? `the model can take ${step}, which the code refused` : `the model cannot take ${step}`}`;
}

async function checkChangedLogs({ modelDir, view, runs, controls }) {
  controls.changed_logs = Object.fromEntries(view.map((name) => [name, NO_VERDICT]));
  const logs = view.flatMap((name) => changedLogs(runs, name).map((run) => ({ name, run })));
  const lines = await during(`the logs with a changed value of ${logs.map(({ name }) => name).join(", ")}, in this order`,
    () => rejectedLines(modelDir, logs.map(({ run }) => run), view));
  const accepted = new Set(logs.filter((_, n) => lines[n] === null).map(({ name }) => name));
  controls.changed_logs = Object.fromEntries(view.map((name) => [name, accepted.has(name) ? "accepted" : "rejected"]));
  if (accepted.size) notEstablished(`the model accepts a log with a changed value of ${[...accepted].join(", ")}`);
}

async function checkGuardRemoved({ modelDir, folder, view, request, controls }) {
  const control = { outcome: NO_VERDICT, runs: 0, rejected: 0 };
  controls.guard_removed = control;
  await during(`without the guard, as ${EDIT_FILE} removes it`, async () => {
    const runs = await drive({ ...request, edit: readEdit(modelDir, folder) });
    control.runs = runs.length;
    control.rejected = rejectedLines(modelDir, runs, view).filter((line) => line !== null).length;
  });
  control.outcome = control.rejected > 0 ? "rejected" : "accepted";
  if (!(control.rejected > 0)) notEstablished(`no run without the guard was rejected: the model accepts all ${control.runs} runs after the edit of ${EDIT_FILE}`);
}

/** Returns the reason why the model disagrees, or null when it agrees. Everything else that decides the verdict is thrown. */
async function findDisagreement({ modelDir, folder, config, repo, commit }, facts) {
  const { view } = config;
  const { actions } = readShape(modelDir, view);
  const { reason, ...checker } = pinnedChecker();
  if (reason !== undefined) notEstablished(`no pinned checker: ${reason}`);
  facts.checker = checker;

  const request = { repo, commit, driverFiles: driverFilesOf(folder), config };
  const runs = await drive({ ...request, runs: config.runs });
  facts.runs = runs.length;
  facts.different_runs = countDifferentRuns(runs);
  facts.actions = countActions(actions, runs);

  const lines = rejectedLines(modelDir, runs, view);
  const rejected = lines.findIndex((line) => line !== null);
  if (rejected >= 0) {
    facts.first_rejected = { run: rejected + 1, line: lines[rejected] };
    return describeRejection(runs, facts.first_rejected);
  }
  if (!(facts.different_runs >= DIFFERENT_RUNS_NEEDED)) notEstablished(`only ${facts.different_runs} of ${facts.runs} runs are different, and ${DIFFERENT_RUNS_NEEDED} are needed`);
  const unshown = actions.filter((name) => !(facts.actions[name].taken > 0));
  if (unshown.length) notEstablished(`no line that was taken shows ${unshown.join(", ")}`);

  await checkChangedLogs({ modelDir, view, runs, controls: facts.controls });
  await checkGuardRemoved({ modelDir, folder, view, request: { ...request, runs: config.control_runs }, controls: facts.controls });
  return null;
}

/**
 * Compares the model in `modelDir` with the code of `commit` in `repo`. `folder` is the guard's conformance folder and `config`
 * its `replay.json`. Resolves to `{verdict, reason, facts}` and never rejects. The verdict is `agrees` (with the reason null),
 * `disagrees` when the checker rejected a run, or `not established` for whatever else kept the comparison from its end.
 *
 * `facts` has `runs`, `different_runs`, `actions` (`{taken, refused}` by name), `first_rejected` (`{run, line}`, counted from 1,
 * or null), `checker` (`{jar, sha256, java}` or null) and `controls`. A control is `"not run"` when the verdict was decided
 * before it. Else `changed_logs` holds `rejected`, `accepted` or `no verdict` for every name of the view, and `guard_removed` is
 * `{outcome, runs, rejected}` with one of the same words and the numbers of runs made and rejected.
 */
export async function decide(request) {
  const facts = { runs: 0, different_runs: 0, actions: {}, first_rejected: null, controls: { changed_logs: NOT_RUN, guard_removed: NOT_RUN }, checker: null };
  try {
    const disagreement = await findDisagreement(request, facts);
    return disagreement === null ? { verdict: "agrees", reason: null, facts } : { verdict: "disagrees", reason: disagreement, facts };
  } catch (err) {
    const reason = err instanceof NotEstablished ? err.message : `the comparison could not be made: ${err?.message ?? err}`;
    return { verdict: "not established", reason, facts };
  }
}
