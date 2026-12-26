import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PLUGIN_ROOT, setupTestEnv } from "./helpers/env.mjs";
import { createConnectedRepo } from "./helpers/replay-connected.mjs";

const SCRIPTS = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts");
const { runDriver } = await import(path.join(SCRIPTS, "replay-driver.mjs"));
const { driverFilesOf } = await import(path.join(SCRIPTS, "replay-verdict.mjs"));
const { driftReport, readCoverage } = await import(path.join(SCRIPTS, "guard-maintain.mjs"));

const env = setupTestEnv("rt-handover-guards-");
after(env.cleanup);
const repo = createConnectedRepo(path.join(env.root, "tree"));

const FIRST_RUNS = 16;
const TASK = "T-1";
const OTHER_TASK = "T-2";

/** Loaded before the driver, it writes down every `resolve_task` call with its outcome and the state file around it. */
const callRecorder = (log) => `import fs from "node:fs";
import { registerHooks } from "node:module";

const stateFiles = new Map();
globalThis[Symbol.for("handover-guards")] = (tools) => {
  const create = tools.create_impl_run.run;
  tools.create_impl_run.run = async function (...args) {
    const created = await create.apply(this, args);
    stateFiles.set(created.run_id, created.state_file);
    return created;
  };
  const resolve = tools.resolve_task.run;
  tools.resolve_task.run = async function (args, ...rest) {
    const readState = () => fs.readFileSync(stateFiles.get(args.run_id), "utf8");
    const call = { run: Number(process.env.REPLAY_RUN), args: structuredClone(args), before: readState(), error: null };
    try {
      return await resolve.call(this, args, ...rest);
    } catch (err) {
      call.error = { name: err.constructor.name, message: err.message };
      throw err;
    } finally {
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ ...call, after: readState() }) + "\\n");
    }
  };
};
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith("/review-tracker/server/review-tracker.mjs")) return loaded;
    return { ...loaded, source: Buffer.from(loaded.source) + '\\nglobalThis[Symbol.for("handover-guards")](tools);\\n' };
  },
});
`;

async function recordFirstRuns() {
  const folder = path.join(env.root, "driver");
  const log = path.join(env.root, "resolve-task.jsonl");
  fs.cpSync(repo.folder("KI-14"), folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "recorder.mjs"), callRecorder(log));
  const config = JSON.parse(fs.readFileSync(path.join(folder, "replay.json"), "utf8"));
  const [node, ...words] = config.driver;
  const { runs, reason } = await runDriver({
    repo: repo.dir, commit: repo.head, runs: FIRST_RUNS, driverFiles: driverFilesOf(folder),
    config: { ...config, driver: [node, "--import", "recorder.mjs", ...words] },
  });
  assert.equal(reason, undefined);
  return { runs, calls: fs.readFileSync(log, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)) };
}

const taskIn = (state, id) => JSON.parse(state).tasks.find((task) => task.id === id);
const confirmedOf = (state, id) => (taskIn(state, id).repros ?? []).filter(({ status }) => status === "verified");

test("P-6.1 KI-14's driver asks for the hand-over to the done task, and logs the tracker's refusal", async () => {
  const { runs, calls } = await recordFirstRuns();
  assert.equal(runs.length, FIRST_RUNS);

  for (const [n, lines] of runs.entries()) {
    const logged = lines.filter(({ action }) => action === "TakeOver");
    const made = calls.filter(({ run }) => run === n + 1);
    assert.deepEqual(
      logged.map(({ refused = false, state }) => ({ refused, taskStatus: state.taskStatus })),
      made.map(({ error, after: state }) => ({ refused: error !== null, taskStatus: taskIn(state, TASK).status === "done" ? "done" : "open" })),
      `run ${n + 1} logs other hand-overs than it asked for`,
    );
    for (const { args, before } of made) {
      assert.deepEqual([args.task_id, args.resolution, args.by_task], [OTHER_TASK, "superseded_by", TASK]);
      assert.ok(confirmedOf(before, OTHER_TASK).length > 0, `run ${n + 1} asks although ${OTHER_TASK} holds no test`);
    }
    for (const { state } of logged.filter(({ refused }) => refused)) assert.deepEqual(state, lines.findLast(({ refused }) => !refused).state);
  }

  const refused = calls.filter(({ error }) => error);
  assert.ok(refused.length > 0, "no hand-over is refused");
  for (const { error, before, after: state } of refused) {
    assert.equal(error.name, "ToolError");
    assert.equal(taskIn(before, TASK).status, "done");
    for (const { id, file } of confirmedOf(before, OTHER_TASK)) assert.ok(error.message.includes(`${OTHER_TASK}/${id} (${file}: `), error.message);
    assert.equal(state, before);
  }
});

const IMPL = "plugins/spec-workflow/review-tracker/server/impl.mjs";
const HANDOVER_DECISION = "  function testsLostByHandOver(s, handOver) {";
const GUARDS = {
  "KI-2": {
    model: "Settle.tla",
    approved: {
      "Rules.tla": "43915a3e08051a0e45b0aee3f72285c3f31360256f369b6b136097f48449dc94",
      "Normal.cfg": "7d5b8526964dbe84a6b048add209f3bfdbd59be75e1ba9e9d030771229dbe54c",
      "Broken.cfg": "58cdca1699c567ead1317d170e7ba776d5d559afcf58e0d65ba60f0d95c41fa1",
    },
    sentence: "On a flagged run, a production MAJOR (not test-hardening, coverage or outside-diff) that no settlement recorded is never capped: its defect stays must-fix and the gate HELD, whichever way it was linked to a settled defect.",
    rules: "Rules: NoSilencedBlocker",
  },
  "KI-14": {
    model: "Converge.tla",
    approved: {
      "Rules.tla": "e53deebff3f8a959a4a09482ccf0ec7fe4ec7f5baa0b349da5116a98f6a3c458",
      "Normal.cfg": "8c59b612cd90ae38ddfe815367620776c20b796ce46eb6bfceee9df2ad6d200a",
      "Broken.cfg": "6a9a8fb6d795aa5d354c5778ef5ecfff3723ee072de3fbec34ba62b465dc34e1",
    },
    sentence: "On a flagged run with container reproductions, a task never closes done while a reproduction verified in an earlier attestation has no credited passing run on the lane's current head.",
    rules: "Rules: NoCloseWithoutCredit",
  },
  "KI-20": {
    model: "Attest.tla",
    approved: {
      "Rules.tla": "eefd55699486300893e439cdf4a6fd2ca20a08c61e2679c6f0ad6f625282ac49",
      "Normal.cfg": "fe14760568f4c2806fa67bb6f34d60e98f0280d480d75a8f7ef27e5b4c0aa0cf",
      "Broken.cfg": "8b1a4274f563c8fb304ad7ef0f0521b97824db5b6c0f7533ffaea533fa19c4b7",
    },
    sentence: "On a flagged run, a task never closes done on an attestation that left a test-integrity flag unanswered.",
    rules: "Rules: NoCloseOnUnanswered",
  },
};

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const linesOf = (file) => fs.readFileSync(path.join(repo.dir, file), "utf8").split("\n");

for (const [id, { model, approved, sentence, rules }] of Object.entries(GUARDS)) {
  const read = (name) => fs.readFileSync(path.join(repo.modelDir(id), name), "utf8");

  test(`P-6.2 the coverage list of ${id} matches the code, and names the function that decides about a hand-over`, () => {
    const { coverage, reason } = readCoverage(repo.modelDir(id));
    assert.equal(reason, undefined);
    coverage.repos.repo.synced = repo.head;
    const report = driftReport(coverage, { repo: repo.dir });
    assert.equal(report.reason, undefined);
    assert.deepEqual(report.lines, []);

    const at = linesOf(IMPL).indexOf(HANDOVER_DECISION) + 1;
    assert.ok(at > 0, "the function that decides about a hand-over is not there");
    const isItem = coverage.items.some(({ path: file, lines: [first, last] }) => file === IMPL && first <= at && at <= last);
    const isExcluded = (coverage.excluded_writers ?? []).some(({ path: file, text }) => file === IMPL && text === HANDOVER_DECISION);
    assert.ok(isItem || isExcluded, `${id} does not name it`);
  });

  test(`P-6.2 every line that the model of ${id} mirrors is where the model says`, () => {
    const mirrored = [...read(model).matchAll(/\\\* mirrors: (\S+):(\d+) "(.*)"/g)];
    assert.ok(mirrored.length > 0);
    for (const [, file, line, text] of mirrored) assert.ok(linesOf(file)[line - 1].includes(text), `${file}:${line} is not ${text}`);
  });

  test(`P-6.2 the rules, the configurations and the sentence of ${id} are the approved ones`, () => {
    const names = fs.readdirSync(repo.modelDir(id)).filter((name) => name === "Rules.tla" || name.endsWith(".cfg"));
    assert.deepEqual(Object.fromEntries(names.map((name) => [name, sha256(read(name))])), approved);
    const description = read("Property.md").split("\n");
    assert.equal(description[2], sentence);
    assert.deepEqual(description.filter((line) => line.startsWith("Rules:")), [rules]);
  });
}
