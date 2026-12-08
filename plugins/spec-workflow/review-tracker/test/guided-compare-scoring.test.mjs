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
const detection = { index: 0, class: "fixture" };

test("P-7.1 exit 1 with a recorded detection is a kill", () => {
  assert.equal(rowOutcome({ timedOut: false, code: 1, data: { spent_calls: 2, detection }, budget: 5 }), "killed");
  assert.equal(rowOutcome({ timedOut: false, code: 1, data: { spent_calls: 0, detection }, budget: 5 }), "killed");
});

test("P-7.2 exit 0 with no detection and the whole budget spent is a survivor", () => {
  assert.equal(rowOutcome({ timedOut: false, code: 0, data: { spent_calls: 5, detection: null }, budget: 5 }), "survived");
  assert.equal(rowOutcome({ timedOut: false, code: 0, data: { spent_calls: 7 }, budget: 5 }), "survived");
});

test("P-7.3 a survivor that spent less than the budget is an infra error", () => {
  assert.equal(rowOutcome({ timedOut: false, code: 0, data: { spent_calls: 0 }, budget: 5 }), "infra_error");
  assert.equal(rowOutcome({ timedOut: false, code: 0, data: { spent_calls: 4, detection: null }, budget: 5 }), "infra_error");
  for (const spent of ["5", 5.5, Number.NaN, null, undefined, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(rowOutcome({ timedOut: false, code: 0, data: { spent_calls: spent }, budget: 5 }), "infra_error", String(spent));
});

test("P-7.4 exit 1 without a detection is an infra error", () => {
  assert.equal(rowOutcome({ timedOut: false, code: 1, data: { spent_calls: 0 }, budget: 5 }), "infra_error");
  assert.equal(rowOutcome({ timedOut: false, code: 1, data: { spent_calls: 5, detection: null }, budget: 5 }), "infra_error");
});

test("P-7.5 exit 0 with a detection, other exit codes and missing results are infra errors", () => {
  assert.equal(rowOutcome({ timedOut: false, code: 0, data: { spent_calls: 5, detection }, budget: 5 }), "infra_error");
  for (const code of [null, 2, 3, 130])
    assert.equal(rowOutcome({ timedOut: false, code, data: { spent_calls: 5, detection }, budget: 5 }), "infra_error", String(code));
  for (const data of [undefined, null, 5, "x"]) {
    assert.equal(rowOutcome({ timedOut: false, code: 0, data, budget: 5 }), "infra_error");
    assert.equal(rowOutcome({ timedOut: false, code: 1, data, budget: 5 }), "infra_error");
  }
});

test("P-7.6 a timed-out row is an infra error whatever it wrote, and importing the module runs nothing", () => {
  assert.equal(rowOutcome({ timedOut: true, code: 1, data: { spent_calls: 2, detection }, budget: 5 }), "infra_error");
  assert.equal(rowOutcome({ timedOut: true, code: 0, data: { spent_calls: 5, detection: null }, budget: 5 }), "infra_error");
  assert.equal(process.exitCode, exitBeforeImport);
});

function comparison(t, driverSource) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-scoring-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const held = path.join(root, "held"), out = path.join(root, "out");
  fs.mkdirSync(held);
  fs.writeFileSync(path.join(held, "trial.json"), JSON.stringify({ ...read(path.join(here, "mutants/impl-no-pause-off.json")), set: "heldout" }));
  const driver = path.join(root, "driver.mjs");
  fs.writeFileSync(driver, driverSource);
  const env = { ...process.env, REVIEW_TRACKER_STATE_DIR: path.join(root, "state") };
  const call = (...args) => spawnSync(process.execPath, [cli, ...args, "--out", out], { encoding: "utf8", env, timeout: 30000 });
  const assigned = call("assign", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", held);
  assert.equal(assigned.status, 0, assigned.stderr);
  const ran = call("execute", "--driver", driver);
  assert.equal(ran.status, 0, ran.stderr);
  const rows = read(path.join(out, "result.json")).rows;
  assert.equal(rows.length, 4);
  const events = fs.readFileSync(path.join(out, "rows.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  return { rows, events };
}

test("P-7.7 through the CLI, zero-call and detection-less rows are recorded as infra errors", (t) => {
  const { rows, events } = comparison(t, `import fs from "node:fs";
const arg = (key) => process.argv[process.argv.indexOf(key) + 1];
fs.writeFileSync(arg("--out"), JSON.stringify({ spent_calls: 0 }));
process.exitCode = arg("--server").includes("/candidate/") ? 1 : 0;`);
  assert.deepEqual(rows.map((row) => row.outcome), ["infra_error", "infra_error", "infra_error", "infra_error"]);
  assert.ok(rows.every((row) => typeof row.reason === "string" && row.reason.length > 0));
  const ends = events.filter((event) => event.type === "end");
  assert.deepEqual(ends.map((event) => event.outcome), ["infra_error", "infra_error", "infra_error", "infra_error"]);
});

test("P-7.8 through the CLI, well-formed kills and survivors are recorded as before, with the roster budget passed to the driver", (t) => {
  const { rows, events } = comparison(t, `import fs from "node:fs";
const arg = (key) => process.argv[process.argv.indexOf(key) + 1];
if (arg("--budget-calls") !== "5") process.exit(4);
const killed = arg("--server").includes("/candidate/");
fs.writeFileSync(arg("--out"), JSON.stringify(killed ? { spent_calls: 2, detection: { index: 0, class: "fixture" } } : { spent_calls: 5, detection: null }));
process.exitCode = killed ? 1 : 0;`);
  assert.deepEqual(rows.map((row) => row.outcome), rows.map((row) => row.mutant === "clean" ? "survived" : "killed"));
  assert.deepEqual(rows.map((row) => row.outcome).sort(), ["killed", "killed", "survived", "survived"]);
  assert.ok(rows.every((row) => row.reason === null && row.driver_result));
  for (const start of events.filter((event) => event.type === "start")) {
    const commands = start.commands;
    assert.equal(commands[commands.indexOf("--budget-calls") + 1], "5");
  }
});
