/**
 * Replays a guard of `monotonic-gate-convergence` on a copy of this tree, and records what its driver did to the tracker.
 *
 *   const copy = createConnectedRepo(dir);
 *   const { exit, lastLine, result, recordings } = await replayGuard(copy, "KI-20", { record: true });
 *   assertLinesAreCalls(recordings[0], readSteps, "KI-20");
 *
 * With `record`, `replay.json` of the copy starts the unchanged driver as `node --import recorder.mjs driver.mjs`, so the module
 * is loaded before the driver, and also in each process that the driver starts with `fork`. The module does not import the
 * tracker, which reads the name of its state folder when it is loaded. A load hook adds a line to `server/review-tracker.mjs`
 * that hands its tools to the module at the moment the driver loads it.
 *
 * The module writes down the lines the driver prints and every call of a tool that the driver makes itself, in order, with every
 * file of the state folder and of the builds' run folders as it was before and after the call. It reads no value of a view:
 * that is up to the test's `readSteps`. A driver has to set `process.env.REPLAY_RUN` to the run's number before the calls of a
 * run, and to `start <k>` before those of the k-th start its process makes. A call is found by that.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { CHECKER_JAR } from "./replay-guard.mjs";
import { cleanChildEnv, initGitRepo, PLUGIN_ROOT } from "./env.mjs";

const SLUG = "monotonic-gate-convergence";
const TREE = path.resolve(PLUGIN_ROOT, "../..");
const PLUGIN = path.relative(TREE, PLUGIN_ROOT);
const SPECS = path.join(".claude", "specs");
const COPIED = [PLUGIN, ...["md", "guards.md", "known-issues.md", "guards", "conformance"].map((part) => path.join(SPECS, `${SLUG}.${part}`))];

const recorder = (folder) => `import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { registerHooks } from "node:module";

const FOLDER = ${JSON.stringify(folder)};
const HAND_OVER = "replay-recorder";
const log = path.join(FOLDER, \`\${process.pid}-\${Date.now()}.jsonl\`);
const note = (entry) => fs.appendFileSync(log, \`\${JSON.stringify(entry)}\\n\`);
note({ started: { cwd: process.cwd(), at: Date.now(), forked: process.channel !== undefined } });

function keep(content) {
  const name = crypto.createHash("sha256").update(content).digest("hex");
  const file = path.join(FOLDER, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, content);
  return name;
}

function* filesBelow(folder) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory() && entry.name !== "worktrees") yield* filesBelow(file);
    else if (entry.isFile()) yield file;
  }
}

const runFolders = new Set();
function takeSnapshot() {
  const folders = [process.env.REVIEW_TRACKER_STATE_DIR, ...runFolders].filter((folder) => fs.existsSync(folder));
  const files = folders.flatMap((folder) => [...filesBelow(folder)]);
  return keep(JSON.stringify(Object.fromEntries(files.map((file) => [file, keep(fs.readFileSync(file))]))));
}

const insideCall = new AsyncLocalStorage();
function record(tools) {
  for (const [name, tool] of Object.entries(tools)) {
    const run = tool.run;
    tool.run = function (args, ...rest) {
      if (insideCall.getStore()) return run.call(this, args, ...rest);
      const call = { tool: name, args: structuredClone(args), label: process.env.REPLAY_RUN ?? null, before: takeSnapshot() };
      const taken = (answer) => {
        if (answer?.state_file) runFolders.add(path.dirname(answer.state_file));
        note({ call: { ...call, answer, after: takeSnapshot() } });
        return answer;
      };
      const thrown = (err) => {
        note({ call: { ...call, error: { name: err.constructor.name, message: err.message }, after: takeSnapshot() } });
        throw err;
      };
      return insideCall.run(true, () => {
        let answer;
        try {
          answer = run.call(this, args, ...rest);
        } catch (err) {
          return thrown(err);
        }
        return typeof answer?.then === "function" ? answer.then(taken, thrown) : taken(answer);
      });
    };
  }
}

globalThis[Symbol.for(HAND_OVER)] = record;
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith("/review-tracker/server/review-tracker.mjs")) return loaded;
    return { ...loaded, source: \`\${Buffer.from(loaded.source)}\\nglobalThis[Symbol.for("\${HAND_OVER}")](tools);\\n\` };
  },
});

const write = process.stdout.write;
process.stdout.write = function (chunk, ...rest) {
  note({ printed: String(chunk) });
  return write.call(this, chunk, ...rest);
};
`;

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/**
 * A git repo in `dir` with one commit that holds the plugin and the guards of this tree, without their stored results.
 * `edits` maps a path to a function that gives the file's new text; they are part of the commit.
 */
export function createConnectedRepo(dir, edits = {}) {
  const repo = initGitRepo(dir, { "README.md": "A copy of the plugin and its connected guards\n" });
  const isResults = (file) => path.basename(file) === "results" && file.includes(`${SLUG}.conformance`);
  for (const part of COPIED) fs.cpSync(path.join(TREE, part), path.join(dir, part), { recursive: true, filter: (file) => !isResults(file) });
  for (const [rel, edit] of Object.entries(edits)) {
    const file = path.join(dir, rel);
    const text = fs.readFileSync(file, "utf8");
    const edited = edit(text);
    assert.notEqual(edited, text, `the edit of ${rel} changes nothing`);
    fs.writeFileSync(file, edited);
  }
  repo.git("add", "-A", "-f");
  repo.git("commit", "-qm", "Add the plugin and the guards");
  return {
    dir,
    head: repo.head(),
    modelDir: (id) => path.join(dir, SPECS, `${SLUG}.guards`, id),
    folder: (id) => path.join(dir, SPECS, `${SLUG}.conformance`, id),
  };
}

function runReplay({ dir, head, modelDir }, id) {
  const command = path.join(dir, PLUGIN, "skills/spec-guard/scripts/guard-replay.mjs");
  const args = [command, path.join(dir, SPECS), SLUG, id, modelDir(id), "--commit", head];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: dir, env: cleanChildEnv({ TLA2TOOLS_JAR: CHECKER_JAR }), stdio: ["ignore", "pipe", "pipe"] });
    const output = { stdout: "", stderr: "" };
    for (const name of Object.keys(output)) child[name].setEncoding("utf8").on("data", (text) => { output[name] += text; });
    child.once("error", reject);
    child.once("close", (exit) => resolve({ exit, stderr: output.stderr, lastLine: output.stdout.trimEnd().split("\n").at(-1) }));
  });
}

function readRecording(folder, processes) {
  const content = (name) => fs.readFileSync(path.join(folder, name), "utf8");
  const snapshot = (name) => {
    const files = JSON.parse(content(name));
    return (file) => (Object.hasOwn(files, file) ? content(files[file]) : null);
  };
  const callsOf = (entries) => entries.filter(({ call }) => call).map(({ call }) => ({ ...call, before: snapshot(call.before), after: snapshot(call.after) }));

  const main = processes.find((entries) => !entries[0].started.forked);
  const lines = main.map(({ printed }) => printed ?? "").join("").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const runs = [...Map.groupBy(lines.filter(({ end }) => !end), ({ run }) => run).values()];
  const calls = processes.map(callsOf);

  const callsOfRun = (run) => {
    const sameProcess = calls.find((list) => list.some(({ label }) => label === String(run)));
    assert.ok(sameProcess, `run ${run} made no call`);
    const own = sameProcess.filter(({ label }) => label === String(run));
    const builds = new Set(own.map(({ args }) => args.run_id));
    const { label: start } = sameProcess.find(({ tool, answer }) => tool === "create_impl_run" && builds.has(answer?.run_id));
    return start === String(run) ? own : [...sameProcess.filter(({ label }) => label === start), ...own];
  };
  return { runs, callsOfRun };
}

function readRecordings(folder) {
  const processes = fs.readdirSync(folder).filter((name) => name.endsWith(".jsonl"))
    .map((name) => fs.readFileSync(path.join(folder, name), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)))
    .sort((a, b) => a[0].started.at - b[0].started.at);
  return [...Map.groupBy(processes, ([{ started }]) => started.cwd).values()].map((group) => readRecording(folder, group));
}

/**
 * Runs `guard-replay.mjs` for a guard of the repo that `createConnectedRepo` made. `runs` replaces the number in `replay.json`.
 * Resolves to the exit code, the last line, stderr, the stored result, the guard's view and, with `record`, one recording per
 * time the driver was started: the runs, the `control_runs` on the unedited code, and those with the edit.
 * A recording has `runs`, the printed lines per run without its end, and `callsOfRun(n)`, the calls of the run's start and of
 * run `n`, counted from 1. A call has `tool`, `args`, `answer` or `error` (`{name, message}`), and `before` and `after`, which
 * give the text of a file, by its absolute path, as it was then, or null.
 */
export async function replayGuard(repo, id, { runs, record = false } = {}) {
  const folder = repo.folder(id);
  const configFile = path.join(folder, "replay.json");
  const config = readJson(configFile);
  if (runs !== undefined) config.runs = runs;
  const recorded = `${repo.dir}-${id}-recorded`;
  if (record) {
    fs.mkdirSync(recorded);
    fs.writeFileSync(path.join(folder, "recorder.mjs"), recorder(recorded));
    const [node, ...words] = config.driver;
    config.driver = [node, "--import", "recorder.mjs", ...words];
  }
  fs.writeFileSync(configFile, JSON.stringify(config));
  const outcome = await runReplay(repo, id);
  const results = path.join(folder, "results");
  const latest = fs.existsSync(results) ? fs.readdirSync(results).sort().at(-1) : undefined;
  return {
    ...outcome,
    result: latest === undefined ? null : readJson(path.join(results, latest)),
    view: config.view,
    recordings: record ? readRecordings(recorded) : [],
  };
}

const VERDICTS = ["FIXED", "PARTIAL", "NOT-FIXED"];
const FLAG_ANSWERS = ["OK", "PROBLEM", "NONE"];
const BLOCKS = ["none", "filed", "stored_confirmed", "stored_unconfirmed", "stored_unsettled"];
const EITHER = [true, false];

const NONE_IN_FLIGHT = /^lane \S+ has no attestation in flight \(status \S+\)$/;
const FLAG_LEFT_OPEN = /^lane \S+: the last attestation left flag\(s\) J-\d+(?:, J-\d+)* unanswered and was not recorded /;
const STALE = /^stale attestation: assigned on (\S+), lane head is /;

/**
 * What a `record_lane_attest` call stands for in the model of a guard: `inputs`, all that the model knows for each action,
 * `isRefusedUnread`, whether the tracker refused the call before it read an answer, and `actionsOf`, the action that an answered
 * call took and the other one, which the driver may log as refused. Each of the two is null when the model has none.
 */
const REVIEWS = {
  "KI-14": {
    inputs: { Record: { v: VERDICTS, b: BLOCKS, others: EITHER } },
    isRefusedUnread: ({ error, before }) => NONE_IN_FLIGHT.test(error.message) && before.laneStatus !== "attesting",
    actionsOf: ({ answer, inputs }) => ({ taken: answer.needs_reattest === true ? null : { action: "Record", inputs }, other: null }),
  },
  "KI-20": {
    inputs: { Record: { v: VERDICTS, a: FLAG_ANSWERS, converges: EITHER }, FirstMiss: { v: VERDICTS } },
    isRefusedUnread({ error: { message }, head }) {
      const [, assigned] = STALE.exec(message) ?? [];
      return assigned === undefined ? [NONE_IN_FLIGHT, FLAG_LEFT_OPEN].some((known) => known.test(message)) : assigned !== head;
    },
    actionsOf({ answer, inputs }) {
      const record = { action: "Record", inputs };
      const firstMiss = { action: "FirstMiss", inputs: { v: inputs.v } };
      if (answer.needs_reattest === true) return { taken: firstMiss, other: record };
      return { taken: record, other: inputs.a === "NONE" ? firstMiss : null };
    },
  },
};

function isKnownTo(model, { action, inputs }) {
  const known = Object.hasOwn(model, action) ? model[action] : null;
  return known !== null && isDeepStrictEqual(Object.keys(inputs).sort(), Object.keys(known).sort())
    && Object.entries(inputs).every(([name, value]) => known[name].includes(value));
}

/** How many of the lines, from the first one on, stand for one call that the tracker refused before it read an answer. */
function countUnread(lines, { before }, model) {
  const end = lines.findIndex((line, n) => {
    const isRepeated = lines.slice(0, n).some(({ action, inputs }) => isDeepStrictEqual({ action, inputs }, { action: line.action, inputs: line.inputs }));
    return !line.refused || isRepeated || !isKnownTo(model, line) || !isDeepStrictEqual(line.state, before);
  });
  return end === -1 ? lines.length : end;
}

/** The lines of an answered review as they have to be, given the first one that is there. */
function linesOfAnswered(first, { before, state }, { taken, other }) {
  const line = { ...taken, state, refused: false };
  const extra = { ...other, state: before, refused: true };
  return other !== null && isDeepStrictEqual(first, extra) ? [extra, line] : [line];
}

/**
 * Compares the lines of one run with the steps that its calls stand for, and returns what is wrong, or null. A step is a line that
 * has to be there, `{action, inputs, state, refused}`, or `{review}`, a recorded `record_lane_attest` call of the guard `id` with
 * what the test read: `before` and `state`, the view before and after it, `head`, the lane's head before it, `answer` or `error` of
 * the call, and for an answered one `inputs`, those of `Record`.
 *
 * - Before the line of an answered review the driver may log the action that the answer says it was not, for KI-20 only: refused,
 *   with the same inputs and the state from before the call.
 * - A review that the tracker refused before it read an answer has one or more refused lines, with the state from before the call
 *   and any inputs that the model knows, each action with the same inputs once. A line goes to the first call that it fits.
 * - A review that was refused for another reason is no step of the model, whatever is logged for it, and neither is for KI-14 one
 *   that the tracker asks for again.
 */
export function findWrongLine(lines, steps, id) {
  const logged = lines.map(({ action, inputs, state, refused = false }) => ({ action, inputs, state, refused }));
  let at = 0;
  const describe = (expected) => `line ${at + 1} is ${JSON.stringify(logged[at] ?? null)}, not ${expected}`;
  for (const { review, ...step } of steps) {
    if (review?.error) {
      const { inputs, isRefusedUnread } = REVIEWS[id];
      if (!isRefusedUnread(review)) return describe(`of a step of the model, which has none for a call that ended with: ${review.error.message}`);
      const count = countUnread(logged.slice(at), review, inputs);
      if (count === 0) return describe(`a refusal of the call that ended with: ${review.error.message}`);
      at += count;
      continue;
    }
    const actions = review && REVIEWS[id].actionsOf(review);
    if (actions?.taken === null) return describe("of a step of the model, which has none for a review that is asked for again");
    for (const expected of review ? linesOfAnswered(logged[at], review, actions) : [step]) {
      if (!isDeepStrictEqual(logged[at], expected)) return describe(JSON.stringify(expected));
      at += 1;
    }
  }
  return at === logged.length ? null : describe("there: no call is left");
}

/**
 * Checks every printed line of every run against the calls of the run. `readSteps(calls)` gives the steps that the calls stand
 * for, with `Init` first, as the test reads them from the calls and the files; `findWrongLine` says what a step is. A guard with
 * reviews hands in its `id`.
 */
export function assertLinesAreCalls({ runs, callsOfRun }, readSteps, id) {
  for (const [n, lines] of runs.entries()) {
    const wrong = findWrongLine(lines, readSteps(callsOfRun(n + 1)), id);
    assert.equal(wrong, null, `run ${n + 1} logs other steps than the calls it made: ${wrong}`);
  }
}
