import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createConnectedRepo, findWrongLine } from "./helpers/replay-connected.mjs";
import { PLUGIN_ROOT, REPO_ROOT, setupTestEnv } from "./helpers/env.mjs";

const env = setupTestEnv("rt-mutation-connected-");
after(env.cleanup);

const SCRIPTS = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts");
const { takeDigests } = await import(path.join(SCRIPTS, "guard-replay.mjs"));
const { compareModels, touchesRule } = await import(path.join(SCRIPTS, "model-compare.mjs"));
const { judgeChange } = await import(path.join(SCRIPTS, "mutation-judge.mjs"));
const { UNSETTLED, changesOf, mutationFolder, mutationState, withReview } = await import(path.join(SCRIPTS, "mutation-results.mjs"));

const SLUG = "monotonic-gate-convergence";
const SPECS = path.join(REPO_ROOT, ".claude", "specs");
const RUNS = { "KI-14": 120, "KI-20": 133 };
const HAVE_TO_BE_REFUSED = { "KI-14": ["Iterate", "Record"], "KI-20": ["Iterate", "Record", "FirstMiss", "AssignAttest"] };
const OF_EACH_WAY = 2;

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const nameOf = ({ file, id }) => `${file}:${id}`;

const tree = createConnectedRepo(path.join(env.root, "tree"));

function readGuard(id) {
  const folder = mutationFolder(SPECS, SLUG, id);
  const names = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  const latest = names.filter((name) => /^\d{8}T\d{6}Z-\d{3,}\.json$/.test(name)).sort().at(-1)?.replace(/\.json$/, "");
  assert.ok(latest, `${id} has no mutation result`);
  const modelDir = path.join(SPECS, `${SLUG}.guards`, id);
  const { view } = readJson(path.join(SPECS, `${SLUG}.conformance`, id, "replay.json"));
  const result = readJson(path.join(folder, `${latest}.json`));
  const reviewFile = path.join(folder, `${latest}.review.json`);
  const lines = fs.readFileSync(path.join(folder, `${latest}.runs.jsonl`), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  return {
    id, modelDir, view, result, latest,
    changes: fs.existsSync(reviewFile) ? withReview(result.changes, readJson(reviewFile)) : result.changes,
    runs: [...Map.groupBy(lines, ({ run }) => run).values()],
    rules: new Map(changesOf(modelDir, view).map((change) => [nameOf(change), change])),
    judged: new Map(),
  };
}

const guards = new Map();
function guardOf(id) {
  if (!guards.has(id)) guards.set(id, readGuard(id));
  return guards.get(id);
}

const stateIn = (specsDir, id) => mutationState({
  specsDir, slug: SLUG, id,
  digests: takeDigests({ folder: tree.folder(id), modelDir: tree.modelDir(id), repo: tree.dir, commit: tree.head }),
});

function judgeNow({ modelDir, view, runs, rules }, name) {
  const change = rules.get(name);
  const answer = judgeChange({ modelDir, change, runs, view });
  if (answer.outcome !== "undecided") return answer;
  const changed = path.join(fs.mkdtempSync(path.join(env.root, "changed-")), "model");
  fs.cpSync(modelDir, changed, { recursive: true });
  const text = fs.readFileSync(path.join(changed, change.file), "utf8");
  fs.writeFileSync(path.join(changed, change.file), text.slice(0, change.start) + change.replacement + text.slice(change.end));
  const isEquivalent = compareModels({ original: modelDir, changed, view }).answer === "same" && !touchesRule(modelDir, change);
  return { outcome: isEquivalent ? "equivalent" : "open", by: "comparison" };
}

function judgeOnce(guard, name) {
  if (!guard.judged.has(name)) guard.judged.set(name, judgeNow(guard, name));
  return guard.judged.get(name);
}

const firstOfEachWay = (changes) => Object.values(Object.groupBy(changes.filter(({ outcome }) => outcome === "caught"), ({ by }) => by))
  .flatMap((ofWay) => ofWay.slice(0, OF_EACH_WAY));

/** The names of the changes that come out otherwise than `changes` says when a part of them is judged with the stored logs. */
function findOtherOutcomes(guard, changes) {
  const isAsBefore = ({ outcome, by }, now) => {
    if (outcome === "harmless, reviewed") return UNSETTLED.includes(now.outcome);
    return outcome === now.outcome && (outcome !== "caught" || by === now.by);
  };
  const settledWithoutCatch = changes.filter(({ outcome }) => ["equivalent", "harmless, reviewed"].includes(outcome));
  return [...settledWithoutCatch, ...firstOfEachWay(changes)]
    .filter((change) => !isAsBefore(change, judgeOnce(guard, nameOf(change)))).map(nameOf);
}

for (const id of Object.keys(RUNS)) {
  test(`P-11.1 the mutation of ${id} is complete for the files in the tree`, () => {
    const { state, text } = stateIn(SPECS, id);
    assert.equal(state, "complete", text);
  });

  test(`P-11.1 the stored logs of ${id} have every run and the refused lines that the result counts`, () => {
    const { runs, result } = guardOf(id);
    assert.equal(runs.length, RUNS[id]);
    const refused = Object.groupBy(runs.flat().filter((line) => line.refused), ({ action }) => action);
    const counted = Object.fromEntries(Object.entries(result.refused).filter(([, count]) => count > 0));
    assert.deepEqual(Object.fromEntries(Object.entries(refused).map(([action, lines]) => [action, lines.length])), counted);
    for (const action of HAVE_TO_BE_REFUSED[id]) assert.ok(counted[action] >= 1, `no ${action} is refused`);
  });

  test(`P-11.1 changes of ${id} that are judged again with the stored logs come out as before`, () => {
    const guard = guardOf(id);
    assert.deepEqual(findOtherOutcomes(guard, guard.changes), []);
  });

  test(`P-11.1 a change of ${id} that was not caught and is stored as caught is found`, () => {
    const guard = guardOf(id);
    const { changes } = guard;
    const uncaught = changes.find(({ outcome }) => outcome !== "caught");
    const { by } = changes.find(({ outcome }) => outcome === "caught");
    const falsified = [{ ...uncaught, outcome: "caught", by }, ...changes.filter((change) => change !== uncaught)];
    assert.deepEqual(findOtherOutcomes(guard, falsified), [nameOf(uncaught)]);
  });

  test(`P-11.1 the logs of ${id} without one line are not the recorded ones`, () => {
    const { result, latest } = guardOf(id);
    const specsDir = path.join(env.root, `${id}-specs`);
    for (const part of ["guards", "conformance", "mutation"]) {
      fs.cpSync(path.join(SPECS, `${SLUG}.${part}`, id), path.join(specsDir, `${SLUG}.${part}`, id), { recursive: true });
    }
    assert.deepEqual(stateIn(specsDir, id), stateIn(SPECS, id));
    const logs = path.join(mutationFolder(specsDir, SLUG, id), `${latest}.runs.jsonl`);
    fs.writeFileSync(logs, fs.readFileSync(logs, "utf8").split("\n").toSpliced(1, 1).join("\n"));
    assert.notEqual(sha256(fs.readFileSync(logs)), result.logs.sha256);
    const { state, text } = stateIn(specsDir, id);
    assert.deepEqual([state, text], ["not run", `not run: the logs of the result ${latest} are not the recorded ones`]);
  });
}

const FIRST_HEAD = "a".repeat(40);
const SECOND_HEAD = "b".repeat(40);
const noneInFlight = (status) => `lane L-1 has no attestation in flight (status ${status})`;
const FLAG_LEFT_OPEN = "lane L-1: the last attestation left flag(s) J-1 unanswered and was not recorded — assign_lane_attest again, then record that one";
const TWIN_LEFT_OPEN = "lane L-1: the last attestation left twin(s) P-1.1 unanswered and was not recorded — assign_lane_attest again, then record that one";
const NO_PLAN_LINE = "lane L-1: the last attestation gave no PLAN line and was not recorded — assign_lane_attest again, then record that one";
const NO_ANSWER = "attester output not found: out.md (ENOENT)";
const staleOn = (assigned) => `stale attestation: assigned on ${assigned}, lane head is ${SECOND_HEAD} — re-assign`;

const refusedLine = (action, inputs, state) => ({ action, inputs, state, refused: true });
const takenLine = (action, inputs, state) => ({ action, inputs, state });
const taken = (action, state) => ({ action, inputs: {}, state, refused: false });
const refusedReview = (message, before, head) => ({ review: { error: { name: "ToolError", message }, before, head } });
const answeredReview = (inputs, before, state, answer = {}) => ({ review: { answer, inputs, before, state } });

const VIEW = {
  start: { iter: 0, laneStatus: "checking", misses: 0 },
  iterated: { iter: 1, laneStatus: "attesting", misses: 0 },
  missed: { iter: 1, laneStatus: "attesting", misses: 1 },
  recorded: { iter: 1, laneStatus: "checking", misses: 1 },
  iteratedAgain: { iter: 2, laneStatus: "attesting", misses: 1 },
};
const MISSED = { v: "FIXED", a: "NONE", converges: true };
const LEFT_OPEN = { v: "PARTIAL", a: "NONE", converges: false };

/** One lane of KI-20: a miss, a second one that is recorded, and a new head that nobody is assigned to. */
const CALLS = {
  init: taken("Init", VIEW.start),
  iterate: taken("Iterate", VIEW.iterated),
  unassigned: refusedReview(noneInFlight("attesting"), VIEW.iterated, FIRST_HEAD),
  assign: taken("AssignAttest", VIEW.iterated),
  miss: answeredReview(MISSED, VIEW.iterated, VIEW.missed, { needs_reattest: true }),
  unanswered: refusedReview(FLAG_LEFT_OPEN, VIEW.missed, FIRST_HEAD),
  assignAgain: taken("AssignAttest", VIEW.missed),
  record: answeredReview(LEFT_OPEN, VIEW.missed, VIEW.recorded),
  iterateAgain: taken("Iterate", VIEW.iteratedAgain),
  stale: refusedReview(staleOn(FIRST_HEAD), VIEW.iteratedAgain, SECOND_HEAD),
};
const LINES = {
  init: [takenLine("Init", {}, VIEW.start)],
  iterate: [takenLine("Iterate", {}, VIEW.iterated)],
  unassigned: [
    refusedLine("Record", { v: "NOT-FIXED", a: "OK", converges: true }, VIEW.iterated),
    refusedLine("FirstMiss", { v: "PARTIAL" }, VIEW.iterated),
  ],
  assign: [takenLine("AssignAttest", {}, VIEW.iterated)],
  miss: [refusedLine("Record", MISSED, VIEW.iterated), takenLine("FirstMiss", { v: "FIXED" }, VIEW.missed)],
  unanswered: [
    refusedLine("FirstMiss", { v: "NOT-FIXED" }, VIEW.missed),
    refusedLine("Record", { v: "FIXED", a: "PROBLEM", converges: false }, VIEW.missed),
    refusedLine("Record", { v: "FIXED", a: "PROBLEM", converges: true }, VIEW.missed),
  ],
  assignAgain: [takenLine("AssignAttest", {}, VIEW.missed)],
  record: [refusedLine("FirstMiss", { v: "PARTIAL" }, VIEW.missed), takenLine("Record", LEFT_OPEN, VIEW.recorded)],
  iterateAgain: [takenLine("Iterate", {}, VIEW.iteratedAgain)],
  stale: [refusedLine("Record", MISSED, VIEW.iteratedAgain), refusedLine("FirstMiss", { v: "FIXED" }, VIEW.iteratedAgain)],
};

const KI14_VIEW = {
  start: { laneStatus: "checking" },
  iterated: { laneStatus: "attesting" },
  done: { laneStatus: "done" },
};
const KI14_REVIEW = { v: "PARTIAL", b: "filed", others: true };
const KI14_CALLS = {
  init: taken("Init", KI14_VIEW.start),
  iterate: taken("Iterate", KI14_VIEW.iterated),
  record: answeredReview(KI14_REVIEW, KI14_VIEW.iterated, KI14_VIEW.done),
  tooLate: refusedReview(noneInFlight("done"), KI14_VIEW.done, FIRST_HEAD),
};
const KI14_LINES = {
  init: [takenLine("Init", {}, KI14_VIEW.start)],
  iterate: [takenLine("Iterate", {}, KI14_VIEW.iterated)],
  record: [takenLine("Record", KI14_REVIEW, KI14_VIEW.done)],
  tooLate: [refusedLine("Record", { v: "FIXED", b: "stored_unsettled", others: false }, KI14_VIEW.done)],
};

const compareKi20 = ({ calls = {}, lines = {} } = {}) =>
  findWrongLine(Object.values({ ...LINES, ...lines }).flat(), Object.values({ ...CALLS, ...calls }), "KI-20");
const compareKi14 = ({ calls = {}, lines = {} } = {}) =>
  findWrongLine(Object.values({ ...KI14_LINES, ...lines }).flat(), Object.values({ ...KI14_CALLS, ...calls }), "KI-14");

function assertFound(compare, cases) {
  for (const [what, edits] of Object.entries(cases)) assert.match(compare(edits) ?? "nothing is wrong", /^line \d+ is /, what);
}

test("P-11.2 the other action of an answered call and any inputs of a call refused unread are accepted for KI-20", () => {
  assert.equal(compareKi20(), null);
});

test("P-11.2 the lines that a driver may leave out are not asked for, but every call has a line", () => {
  const [ofMiss, ofRecord] = [LINES.miss, LINES.record].map((lines) => lines.slice(1));
  assert.equal(compareKi20({ lines: { miss: ofMiss, record: ofRecord, stale: LINES.stale.slice(1) } }), null);
  assertFound(compareKi20, {
    "no line for a call that was answered": { lines: { record: LINES.record.slice(0, 1) } },
    "no line for a call that was refused unread": { lines: { unassigned: [] } },
    "no line for the last call": { lines: { stale: [] } },
  });
});

test("P-11.2 an extra line that is not the other action of its answered call is found", () => {
  const [recordRefused, missed] = LINES.miss;
  const [missRefused, recorded] = LINES.record;
  const withFlagAnswered = { ...LEFT_OPEN, a: "OK" };
  assertFound(compareKi20, {
    "the miss that the call took": { lines: { miss: [refusedLine("FirstMiss", { v: "FIXED" }, VIEW.iterated), missed] } },
    "the record that the call took": { lines: { record: [refusedLine("Record", LEFT_OPEN, VIEW.missed), recorded] } },
    "a miss when the flag was answered": {
      calls: { record: answeredReview(withFlagAnswered, VIEW.missed, VIEW.recorded) },
      lines: { record: [missRefused, takenLine("Record", withFlagAnswered, VIEW.recorded)] },
    },
    "a record with other inputs": { lines: { miss: [refusedLine("Record", { ...MISSED, converges: false }, VIEW.iterated), missed] } },
    "a miss with other inputs": { lines: { record: [refusedLine("FirstMiss", { v: "FIXED" }, VIEW.missed), recorded] } },
    "a record with the state after the call": { lines: { miss: [refusedLine("Record", MISSED, VIEW.missed), missed] } },
    "a miss with the state after the call": { lines: { record: [refusedLine("FirstMiss", { v: "PARTIAL" }, VIEW.recorded), recorded] } },
    "a record behind its call": { lines: { miss: [missed, recordRefused] } },
    "a miss behind its call": { lines: { record: [recorded, missRefused] } },
    "the other action twice": { lines: { record: [missRefused, missRefused, recorded] } },
    "the other action as taken": { lines: { miss: [{ ...recordRefused, refused: false }, missed] } },
  });
});

test("P-11.2 a refused line of a call that was not refused unread is found", () => {
  const anyInputs = refusedLine("Record", { v: "NOT-FIXED", a: "OK", converges: true }, VIEW.missed);
  assertFound(compareKi20, {
    "the call succeeded": { lines: { record: [anyInputs, ...LINES.record] } },
    "the call succeeded and has no line of its own": { lines: { record: [anyInputs] } },
    "a missing answer": { calls: { unanswered: refusedReview(NO_ANSWER, VIEW.missed, FIRST_HEAD) } },
    "a twin that was left open": { calls: { unanswered: refusedReview(TWIN_LEFT_OPEN, VIEW.missed, FIRST_HEAD) } },
    "no PLAN line": { calls: { unanswered: refusedReview(NO_PLAN_LINE, VIEW.missed, FIRST_HEAD) } },
    "no call": { lines: { iterate: [...LINES.iterate, refusedLine("Iterate", {}, VIEW.iterated)] } },
  });
});

test("P-11.2 a line of a call refused unread with another state, unknown inputs or a double is found", () => {
  const [record, miss] = LINES.stale;
  assertFound(compareKi20, {
    "another state": { lines: { stale: [{ ...record, state: VIEW.recorded }, miss] } },
    "another state in the second line": { lines: { stale: [record, { ...miss, state: VIEW.recorded }] } },
    "the same record twice": { lines: { stale: [record, miss, record] } },
    "the same miss twice": { lines: { unassigned: [...LINES.unassigned, LINES.unassigned[1]] } },
    "a verdict that the model does not know": { lines: { stale: [{ ...record, inputs: { ...MISSED, v: "MAYBE" } }] } },
    "an input that the model does not know": { lines: { stale: [{ ...record, inputs: { ...MISSED, b: "none" } }] } },
    "an input too few": { lines: { stale: [{ ...record, inputs: { v: "FIXED", a: "NONE" } }] } },
    "another action": { lines: { stale: [refusedLine("AssignAttest", {}, VIEW.iteratedAgain)] } },
    "a line that was not refused": { lines: { stale: [{ ...record, refused: false }] } },
  });
});

test("P-11.2 a stale attestation that was assigned on the lane's own head is found", () => {
  assertFound(compareKi20, {
    "the message names the lane's head": { calls: { stale: refusedReview(staleOn(SECOND_HEAD), VIEW.iteratedAgain, SECOND_HEAD) } },
    "the state file has the head that the message calls earlier": { calls: { stale: refusedReview(staleOn(FIRST_HEAD), VIEW.iteratedAgain, FIRST_HEAD) } },
  });
});

test("P-11.2 a refused Record of KI-14 has any inputs, and only when no attestation is in flight and the lane is not attesting", () => {
  assert.equal(compareKi14(), null);
  const [tooLate] = KI14_LINES.tooLate;
  const attesting = { ...tooLate, state: KI14_VIEW.iterated };
  assertFound(({ calls, lines }) => findWrongLine(lines, calls, "KI-14"), {
    "the lane is attesting": {
      calls: [KI14_CALLS.init, KI14_CALLS.iterate, refusedReview(noneInFlight("attesting"), KI14_VIEW.iterated, FIRST_HEAD), KI14_CALLS.record],
      lines: [...KI14_LINES.init, ...KI14_LINES.iterate, attesting, ...KI14_LINES.record],
    },
  });
  assertFound(compareKi14, {
    "a flag was left open": { calls: { tooLate: refusedReview(FLAG_LEFT_OPEN, KI14_VIEW.done, FIRST_HEAD) } },
    "the attestation is stale": { calls: { tooLate: refusedReview(staleOn(FIRST_HEAD), KI14_VIEW.done, SECOND_HEAD) } },
    "another state": { lines: { tooLate: [attesting] } },
    "the same line twice": { lines: { tooLate: [tooLate, tooLate] } },
    "a block that the model does not know": { lines: { tooLate: [{ ...tooLate, inputs: { ...tooLate.inputs, b: "misshapen" } }] } },
  });
});

test("P-11.2 KI-14 has no FirstMiss and no other action of an answered call", () => {
  const miss = (state) => refusedLine("FirstMiss", { v: "PARTIAL" }, state);
  const missTaken = takenLine("FirstMiss", { v: "PARTIAL" }, KI14_VIEW.iterated);
  const otherRecord = refusedLine("Record", KI14_REVIEW, KI14_VIEW.iterated);
  const askedAgain = answeredReview(KI14_REVIEW, KI14_VIEW.iterated, KI14_VIEW.iterated, { needs_reattest: true });
  assertFound(compareKi14, {
    "a FirstMiss for a call refused unread": { lines: { tooLate: [miss(KI14_VIEW.done)] } },
    "a FirstMiss beside a Record": { lines: { tooLate: [...KI14_LINES.tooLate, miss(KI14_VIEW.done)] } },
    "a FirstMiss before an answered call": { lines: { record: [miss(KI14_VIEW.iterated), ...KI14_LINES.record] } },
    "a taken Record for a review that is asked for again": {
      calls: { record: askedAgain }, lines: { record: [takenLine("Record", KI14_REVIEW, KI14_VIEW.iterated)] },
    },
    "a FirstMiss for a review that is asked for again": { calls: { record: askedAgain }, lines: { record: [missTaken] } },
    "a Record beside it": { calls: { record: askedAgain }, lines: { record: [otherRecord, missTaken] } },
    "a Record before an answered call": { lines: { record: [otherRecord, ...KI14_LINES.record] } },
  });
});
