/**
 * Decides whether a guard's model agrees with the real code: judges logged runs of the code, then shows with two controls that
 * the comparison can fail. It writes nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { readCoverage } from "./guard-maintain.mjs";
import { runDriver } from "./replay-driver.mjs";
import { countStates, judge, modelShape, pinnedChecker, readModel, ruleVariables } from "./replay-trace.mjs";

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

/** A text that is equal for two lists of lines exactly when they ask for the same actions with the same inputs. */
const stepsKey = (lines) => dataKey(lines.map(({ action, inputs }) => [action, inputs]));

/** How many runs differ in the actions they asked for and their inputs. What the code did with them does not count. */
export const countDifferentRuns = (runs) => new Set(runs.map(stepsKey)).size;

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
 * For each of `actions` that a run shows as taken, a run that ends with a taken line of it and has another value of `name` on
 * that last line. It is the first such line whose value is the same as on the line before it, else the first such line.
 */
export function changedLogs(runs, name, actions) {
  const valueOf = (line) => line.state[name];
  const keys = runs.map((run) => run.map((line) => dataKey(valueOf(line))));
  return actions.flatMap((action) => {
    const taken = runs.flatMap((run, r) => run.flatMap((line, l) => (line.action === action && !line.refused ? [{ r, l }] : [])));
    if (taken.length === 0) return [];
    const { r, l } = taken.find((place) => keys[place.r][place.l] === keys[place.r][place.l - 1]) ?? taken[0];
    const line = runs[r][l];
    const value = valueOf(line);
    const differs = (other) => dataKey(other) !== keys[r][l] && sameType(value, other);
    const other = runs.values().flatMap((run) => run.map(valueOf)).find(differs) ?? alterations(value).find(differs);
    if (other === undefined) notEstablished(`the logs show no value of ${name} that can be changed`);
    return [[...runs[r].slice(0, l), { ...line, state: { ...line.state, [name]: other } }]];
  });
}

/** The other definitions of the view that read a variable `name` stands for: they would tell its value when it is left out. */
function otherReaders(model, view, name) {
  const readBy = (one) => (model.variables.includes(one) ? [one] : ruleVariables(model, `INVARIANT ${one}`));
  const read = new Set(readBy(name));
  return view.filter((one) => one !== name && !model.variables.includes(one) && readBy(one).some((variable) => read.has(variable)));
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
  return { model, actions: shape.actions };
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

/** The first rejected run and its line, both counted from 1, or null. */
function firstRejected(modelDir, runs, view) {
  const lines = rejectedLines(modelDir, runs, view);
  const run = lines.findIndex((line) => line !== null);
  return run < 0 ? null : { run: run + 1, line: lines[run] };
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

/** For each log the number of states that fit it, when its last line is compared without the names `leftOut` gives for it. */
async function statesAtEnd({ modelDir, view, logs, leftOut }) {
  if (logs.length === 0) return [];
  const counts = await during(`the logs with a changed value of ${logs.map(({ name }) => name).join(", ")}, in this order`, () => {
    const { runs, reason } = countStates(modelDir, logs.map(({ run }) => run), view, logs.map(leftOut));
    return reason === undefined ? runs : notEstablished(reason);
  });
  return logs.map(({ name, run }, n) => {
    const states = counts?.[n];
    if (!Array.isArray(states) || states.length !== run.length || !states.every(Number.isInteger)) notEstablished(`the checker did not count the states for a log of ${name}`);
    const unsettled = states.slice(0, -1).findIndex((count) => count !== 1);
    if (unsettled >= 0) notEstablished(`${states[unsettled]} states and not one fit line ${unsettled + 1} of a log with a changed value of ${name} on line ${run.length}`);
    return states.at(-1);
  });
}

/**
 * A changed log counts only where the model fixes the value: where one state fits the same log when the name is not compared.
 * There every other value is wrong. `actions` leaves out the steps that change nothing, which fix every value.
 */
async function checkChangedLogs({ modelDir, model, actions, view, runs, controls }) {
  controls.changed_logs = Object.fromEntries(view.map((name) => [name, NO_VERDICT]));
  const logs = view.flatMap((name) => {
    const readers = otherReaders(model, view, name);
    return changedLogs(runs, name, actions).map((run) => ({ name, run, readers }));
  });
  const withoutName = await statesAtEnd({ modelDir, view, logs, leftOut: ({ name, readers }) => [name, ...readers] });
  const unfit = logs.find((_, n) => withoutName[n] < 1);
  if (unfit) notEstablished(`no state fits a log of the code that is compared without ${unfit.name} on its last line`);

  const fixed = logs.filter((_, n) => withoutName[n] === 1);
  const withName = await statesAtEnd({ modelDir, view, logs: fixed, leftOut: ({ readers }) => readers });
  const unseen = new Set(fixed.filter((_, n) => withName[n] !== 0).map(({ name }) => name));
  const rejected = new Set(fixed.map(({ name }) => name).filter((name) => !unseen.has(name)));
  controls.changed_logs = Object.fromEntries(view.map((name) => [name, rejected.has(name) ? "rejected" : "accepted"]));
  if (unseen.size) notEstablished(`the comparison does not see ${[...unseen].join(", ")}: a log with a wrong value of it was accepted`);
  const free = view.filter((name) => !rejected.has(name));
  if (free.length) notEstablished(`the model leaves the value of ${free.join(", ")} free after every action`);
}

/** The driver may choose its runs by their number, so the runs of the control are also made with the guard in place. */
function judgeUneditedControl({ modelDir, view, request }) {
  return during("the runs made on the unedited code for the control", async () => {
    const runs = await drive(request);
    return { runs, rejected: firstRejected(modelDir, runs, view) };
  });
}

/**
 * How many runs were rejected because of the edit: run r counts when run r with the guard asked for the same steps up to and
 * including the rejected line. `lines` has the rejected line per run, or null, and every run with the guard was accepted.
 */
export function countRejectedByEdit(runs, lines, runsWithGuard) {
  return lines.filter((line, r) => line !== null && stepsKey(runs[r].slice(0, line)) === stepsKey(runsWithGuard[r].slice(0, line))).length;
}

async function checkGuardRemoved({ modelDir, folder, view, request, runsWithGuard, controls }) {
  const control = { outcome: NO_VERDICT, runs: 0, rejected: 0 };
  controls.guard_removed = control;
  const lines = await during(`without the guard, as ${EDIT_FILE} removes it`, async () => {
    const runs = await drive({ ...request, edit: readEdit(modelDir, folder) });
    control.runs = runs.length;
    const rejected = rejectedLines(modelDir, runs, view);
    control.rejected = countRejectedByEdit(runs, rejected, runsWithGuard);
    return rejected;
  });
  if (!(control.rejected > 0) && lines.some((line) => line !== null)) notEstablished("the runs rejected without the guard asked for other steps than the runs with it");
  control.outcome = control.rejected > 0 ? "rejected" : "accepted";
  if (!(control.rejected > 0)) notEstablished(`no run without the guard was rejected: the model accepts all ${control.runs} runs after the edit of ${EDIT_FILE}`);
}

/** Returns the reason why the model disagrees, or null when it agrees. Everything else that decides the verdict is thrown. */
async function findDisagreement({ modelDir, folder, config, repo, commit }, facts) {
  const { view } = config;
  const { model, actions } = readShape(modelDir, view);
  const { reason, ...checker } = pinnedChecker();
  if (reason !== undefined) notEstablished(`no pinned checker: ${reason}`);
  facts.checker = checker;

  const request = { repo, commit, driverFiles: driverFilesOf(folder), config };
  const runs = await drive({ ...request, runs: config.runs });
  facts.runs = runs.length;
  facts.different_runs = countDifferentRuns(runs);
  facts.actions = countActions(actions, runs);

  facts.first_rejected = firstRejected(modelDir, runs, view);
  if (facts.first_rejected) return describeRejection(runs, facts.first_rejected);
  if (!(facts.different_runs >= DIFFERENT_RUNS_NEEDED)) notEstablished(`only ${facts.different_runs} of ${facts.runs} runs are different, and ${DIFFERENT_RUNS_NEEDED} are needed`);
  const unshown = actions.filter((name) => !(facts.actions[name].taken > 0));
  if (unshown.length) notEstablished(`no line that was taken shows ${unshown.join(", ")}`);

  await checkChangedLogs({ modelDir, model, actions, view, runs, controls: facts.controls });

  const controlRequest = { ...request, runs: config.control_runs };
  const unedited = await judgeUneditedControl({ modelDir, view, request: controlRequest });
  if (unedited.rejected) {
    facts.first_rejected = unedited.rejected;
    return `${describeRejection(unedited.runs, unedited.rejected)}; it is one of the ${unedited.runs.length} runs made on the unedited code for the control`;
  }
  await checkGuardRemoved({ modelDir, folder, view, request: controlRequest, runsWithGuard: unedited.runs, controls: facts.controls });
  return null;
}

/**
 * Compares the model in `modelDir` with the code of `commit` in `repo`. `folder` is the guard's conformance folder and `config`
 * its `replay.json`. Resolves to `{verdict, reason, facts}` and never rejects. The verdict is `agrees` (with the reason null),
 * `disagrees` when the checker rejected a run, or `not established` for whatever else kept the comparison from its end.
 * Known limit: a run without the guard is matched to the run with it by the actions and inputs they log. When what the code
 * does with the same steps depends on chance, on the time or on something not logged, a rejection may come from that and not
 * from the edit.
 *
 * `facts` has `runs`, `different_runs`, `actions` (`{taken, refused}` by name), `first_rejected` (`{run, line}`, counted from 1,
 * or null; the reason says when it is one of the control's runs on the unedited code), `checker` (`{jar, sha256, java}` or null)
 * and `controls`. A control is `"not run"` when the verdict was decided before it. Else `changed_logs` holds `rejected`,
 * `accepted` or `no verdict` for every name of the view, where `accepted` means that the model leaves the name free or that the
 * comparison does not see it. `guard_removed` is `{outcome, runs, rejected}` with one of the same words, the number of runs
 * made, and the number of rejected ones that asked for the same steps as with the guard. Its outcome is also `no verdict` when
 * every rejected run asked for other steps.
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
