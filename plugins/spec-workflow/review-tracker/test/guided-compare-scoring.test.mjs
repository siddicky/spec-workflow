import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const exitBeforeImport = process.exitCode;
const { rowOutcome } = await import("./guided-compare.mjs");

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "guided-compare.mjs");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const detection = { index: 0 };

test("P-7.1 exit 0 after zero calls is an infra error", () => {
  assert.equal(rowOutcome({ timedOut: false, code: 0, data: { spent_calls: 0 }, budget: 100 }), "infra_error");
});

test("P-7.2 exit 1 without a detection is an infra error", () => {
  assert.equal(rowOutcome({ timedOut: false, code: 1, data: { spent_calls: 0 }, budget: 100 }), "infra_error");
  assert.equal(rowOutcome({ timedOut: false, code: 1, data: { spent_calls: 0, detection: null }, budget: 100 }), "infra_error");
});

test("P-7.3 exit 1 with a detection is a kill", () => {
  assert.equal(rowOutcome({ timedOut: false, code: 1, data: { spent_calls: 0, detection }, budget: 100 }), "killed");
});

test("P-7.4 a survivor needs exit 0, no detection and the whole budget spent", () => {
  assert.equal(rowOutcome({ timedOut: false, code: 0, data: { spent_calls: 100, detection: null }, budget: 100 }), "survived");
  assert.equal(rowOutcome({ timedOut: false, code: 0, data: { spent_calls: 99, detection: null }, budget: 100 }), "infra_error");
  assert.equal(rowOutcome({ timedOut: false, code: 0, data: { spent_calls: 100, detection }, budget: 100 }), "infra_error");
});

test("P-7.5 a timed-out row or a missing result is an infra error", () => {
  assert.equal(rowOutcome({ timedOut: true, code: 1, data: { spent_calls: 100, detection }, budget: 100 }), "infra_error");
  assert.equal(rowOutcome({ timedOut: false, code: 1, data: undefined, budget: 100 }), "infra_error");
  assert.equal(rowOutcome({ timedOut: false, code: 0, data: undefined, budget: 100 }), "infra_error");
});

test("rowOutcome rejects malformed spent_calls, other exit codes and non-object results", () => {
  assert.equal(rowOutcome({ timedOut: false, code: 0, data: { spent_calls: 7 }, budget: 5 }), "survived");
  for (const spent of ["5", 5.5, Number.NaN, null, undefined, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(rowOutcome({ timedOut: false, code: 0, data: { spent_calls: spent }, budget: 5 }), "infra_error", String(spent));
  for (const code of [null, 2, 3, 130])
    assert.equal(rowOutcome({ timedOut: false, code, data: { spent_calls: 5, detection }, budget: 5 }), "infra_error", String(code));
  for (const data of [null, 5, "x"]) {
    assert.equal(rowOutcome({ timedOut: false, code: 0, data, budget: 5 }), "infra_error");
    assert.equal(rowOutcome({ timedOut: false, code: 1, data, budget: 5 }), "infra_error");
  }
});

test("importing guided-compare.mjs runs nothing", () => {
  assert.equal(process.exitCode, exitBeforeImport);
});

// The driver looks up what to write and how to exit by row: `<arm>/<candidate|clean>`. It also records the
// --budget-calls it received in its work dir, so the test can check what execute passed it.
const driverSource = `import fs from "node:fs";
import path from "node:path";
const arg = (key) => process.argv[process.argv.indexOf(key) + 1];
fs.writeFileSync(path.join(arg("--work"), "budget-received.txt"), String(arg("--budget-calls")));
const plan = JSON.parse(fs.readFileSync(process.env.SCORING_PLAN, "utf8"));
const key = arg("--arm") + "/" + (arg("--server").includes("/candidate/") ? "candidate" : "clean");
const { result, exit } = plan[key];
fs.writeFileSync(arg("--out"), JSON.stringify(result));
process.exitCode = exit;`;

// Runs assign (budget 5 unless given, one seed, one held-out mutant) and execute through the CLI. `plan` maps each of the four rows
// (`seeded|guided` x `candidate|clean`) to the result the driver writes and its exit code.
function comparison(t, plan, budget = 5) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-scoring-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const held = path.join(root, "held"), out = path.join(root, "out");
  fs.mkdirSync(held);
  fs.writeFileSync(path.join(held, "trial.json"), JSON.stringify({ ...read(path.join(here, "mutants/impl-no-pause-off.json")), set: "heldout" }));
  const driver = path.join(root, "driver.mjs");
  fs.writeFileSync(driver, driverSource);
  const planFile = path.join(root, "plan.json");
  fs.writeFileSync(planFile, JSON.stringify(plan));
  const env = { ...process.env, REVIEW_TRACKER_STATE_DIR: path.join(root, "state"), SCORING_PLAN: planFile };
  const call = (...args) => spawnSync(process.execPath, [cli, ...args, "--out", out], { encoding: "utf8", env, timeout: 30000 });
  const assigned = call("assign", "--seeds", "1", "--budget-calls", String(budget), "--heldout-dir", held);
  assert.equal(assigned.status, 0, assigned.stderr);
  assert.equal(read(path.join(out, "roster.json")).budget, budget);
  const ran = call("execute", "--driver", driver);
  assert.equal(ran.status, 0, ran.stderr);
  const rows = read(path.join(out, "result.json")).rows;
  assert.equal(rows.length, 4);
  const ends = fs.readFileSync(path.join(out, "rows.jsonl"), "utf8").trim().split("\n").map(JSON.parse).filter((e) => e.type === "end");
  assert.equal(ends.length, 4);
  const key = (row) => `${row.arm}/${row.mutant === "clean" ? "clean" : "candidate"}`;
  const byKey = Object.fromEntries(rows.map((row) => {
    const end = ends.find((e) => e.row_id === row.row_id);
    const budget = fs.readFileSync(path.join(out, "runs", String(row.seed), row.arm, row.mutant, "budget-received.txt"), "utf8");
    return [key(row), { row, end, budget }];
  }));
  assert.deepEqual(Object.keys(byKey).sort(), Object.keys(plan).sort());
  return byKey;
}

function assertRecorded(rows, key, outcome) {
  assert.equal(rows[key].end.outcome, outcome, `${key} end event`);
  assert.equal(rows[key].row.outcome, outcome, `${key} result.json`);
  if (outcome === "infra_error") assert.ok(typeof rows[key].row.reason === "string" && rows[key].row.reason.length > 0, key);
  else assert.equal(rows[key].row.reason, null, key);
}

test("P-7.6 through execute: zero-call and detection-less rows are infra errors, well-formed kills and survivors are recorded", (t) => {
  const rows = comparison(t, {
    "seeded/candidate": { result: { spent_calls: 0 }, exit: 0 },
    "seeded/clean": { result: { spent_calls: 0 }, exit: 1 },
    "guided/candidate": { result: { spent_calls: 2, detection }, exit: 1 },
    "guided/clean": { result: { spent_calls: 5, detection: null }, exit: 0 },
  });
  assertRecorded(rows, "seeded/candidate", "infra_error");
  assertRecorded(rows, "seeded/clean", "infra_error");
  assertRecorded(rows, "guided/candidate", "killed");
  assertRecorded(rows, "guided/clean", "survived");
});

test("P-7.7 through execute: an under-budget survivor and an exit-0 detection are infra errors, and every driver got budget 5", (t) => {
  const rows = comparison(t, {
    "seeded/candidate": { result: { spent_calls: 4, detection: null }, exit: 0 },
    "seeded/clean": { result: { spent_calls: 5, detection }, exit: 0 },
    "guided/candidate": { result: { spent_calls: 4 }, exit: 0 },
    "guided/clean": { result: { spent_calls: 5, detection }, exit: 0 },
  });
  for (const key of Object.keys(rows)) {
    assertRecorded(rows, key, "infra_error");
    assert.equal(rows[key].budget, "5", key);
    const commands = rows[key].row.commands;
    assert.equal(commands[commands.indexOf("--budget-calls") + 1], "5", key);
  }
});

test("P-7.8 through execute: a survivor one call over budget is recorded survived", (t) => {
  const rows = comparison(t, {
    "seeded/candidate": { result: { spent_calls: 6, detection: null }, exit: 0 },
    "seeded/clean": { result: { spent_calls: 6 }, exit: 0 },
    "guided/candidate": { result: { spent_calls: 6, detection: null }, exit: 0 },
    "guided/clean": { result: { spent_calls: 6, detection: null }, exit: 0 },
  });
  for (const key of Object.keys(rows)) assertRecorded(rows, key, "survived");
});

test("through execute: scoring follows the roster budget, so the same detection-free call count survives at one budget and is an infra error at another", (t) => {
  const fiveCalls = { result: { spent_calls: 5, detection: null }, exit: 0 };
  const plan = { "seeded/candidate": fiveCalls, "seeded/clean": fiveCalls, "guided/candidate": fiveCalls, "guided/clean": fiveCalls };
  for (const [budget, outcome] of [[3, "survived"], [7, "infra_error"]]) {
    const rows = comparison(t, plan, budget);
    for (const key of Object.keys(rows)) {
      assertRecorded(rows, key, outcome);
      assert.equal(rows[key].budget, String(budget), key);
      const commands = rows[key].row.commands;
      assert.equal(commands[commands.indexOf("--budget-calls") + 1], String(budget), key);
      if (outcome === "infra_error") assert.match(rows[key].row.reason, new RegExp(`5 of ${budget} budgeted calls`), key);
    }
  }
});
