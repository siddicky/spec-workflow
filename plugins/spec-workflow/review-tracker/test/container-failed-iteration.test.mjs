// A container check that ran and failed is a failed iteration (verification-integrity plan step 3, AC-1 to AC-3; it closes
// harness-realign KI-42). When a lane's host checks all pass and a claim's check fails in the approved environment,
// `record_lane_iteration` records the iteration as failed (the lane iterates again, or returns at the cap) and the next
// executor prompt names each failed claim. Anything else that leaves a claim unproven is refused as before, with no iteration
// used: a deployment that cannot start, a check that throws, a claim with no receipt, a receipt of another recipe, a
// contradicted receipt.
//
// Every container answer comes from the fake docker's exec rules; nothing here starts a real container.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText,
  drivers, receiptsOf, read, write, refused,
} from "./helpers/realign.mjs";

const root = tmpRoot("rt-container-failed-");
const stateDir = path.join(root, "state");
const home = path.join(root, "home");
fs.mkdirSync(home);
Object.assign(process.env, {
  HOME: home,
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
});
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools } = await import("../server/review-tracker.mjs");
const driver = drivers(tools);

// the executor of every scenario: it makes the step's file, so the host check (`test -f src/f1.txt`) passes
const EXECUTOR = "mkdir -p src && echo 1 > src/f1.txt";
const TIMEOUT_REASON = "check exceeded its time or output limit";
const check = (claim, { service = "web", argv = ["echo", `${claim}: ok`] } = {}) => ({ service, argv, expected: `${claim}: ok`, observation: `${claim} holds` });
// a one-step plan whose step delivers every criterion in `acs`: its one task carries all of them as claims
function planFor(dir, acs) {
  const extra = acs.slice(1).map((ac) => `| ${ac} | 1 | [static_assertion] [new] \`test -f src/f1.txt\` |`).join("\n");
  const text = planText({ steps: 1 }).replace(/^(\| AC-1 \|.*)$/m, (row) => (extra ? `${row}\n${extra}` : row));
  const file = path.join(dir, "build.plan.md");
  write(file, text);
  return file;
}
let scenarios = 0;
// A new-rules build with one task (T-1) routed and its lane's first iteration run under the fake executor, not yet recorded.
// exec: the fake docker's exec rules; checks / manual: the claims' automatic checks and manual procedures.
async function scenario({ acs = ["AC-1"], checks = { "AC-1": check("AC-1") }, manual = {}, exec = [], control = {}, recipeOverrides = {}, params = {} } = {}) {
  const dir = path.join(root, `s${++scenarios}`);
  fs.mkdirSync(dir);
  const docker = installFakeDocker(dir, { exec, ...control });
  const repo = makeRepo(dir, "repo", { stateDir, recipeOverrides });
  const run = await createNewRulesBuild(tools, dir, {
    repo, plan: planFor(dir, acs),
    runtime: { checks, ...(Object.keys(manual).length ? { manual_checks: manual } : {}) },
    params,
  });
  await driver.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const lane = await driver.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  const ran = (await import("node:child_process")).spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", timeout: 120000, env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: EXECUTOR } });
  assert.equal(ran.status, 0, ran.stderr);
  const record = () => driver.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  const state = () => read(run.state_file);
  const laneNow = () => state().lanes.find((l) => l.id === lane.lane_id);
  const taskNow = () => state().tasks.find((t) => t.id === "T-1");
  const receipts = () => receiptsOf(stateDir, run.run_id);
  // a receipt for `claim` on this lane's head, copied from the receipt of `from` (same target, source and recipe) and changed
  const writeReceipt = (from, claim, changes) => {
    const model = receipts().find((r) => r.claim === from && r.target.startsWith("lane:"));
    assert.ok(model, `a lane receipt for ${from} to model ${claim}'s on`);
    const receipt = { ...model, claim, evidence_id: "E-" + crypto.randomBytes(16).toString("hex"), finished_at: new Date(Date.now() + 1000).toISOString(), ...changes };
    write(path.join(stateDir, "orbstack", run.run_id, `${receipt.evidence_id}.json`), receipt);
    return receipt;
  };
  const nextPrompt = async () => fs.readFileSync((await driver.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" })).prompt_file, "utf8");
  return { dir, repo, run, lane, docker, record, laneNow, taskNow, receipts, writeReceipt, nextPrompt };
}
const assertNotRecorded = (s) => {
  assert.equal(s.laneNow().iterations, 0);
  assert.equal(s.laneNow().status, "running");
};
// The scenario of two claims on one task, AC-1 automatic and passing, AC-2 with only a manual procedure. The first record is
// refused for AC-2 and leaves AC-1's verified receipt, which is the model for the receipt a test then writes for AC-2.
async function manualClaimScenario() {
  const s = await scenario({
    acs: ["AC-1", "AC-2"], checks: { "AC-1": check("AC-1") }, manual: { "AC-2": "run the procedure for AC-2" },
    exec: [{ when: "echo AC-1: ok", stdout: "AC-1: ok\n" }],
  });
  assert.match(await refused(s.record()), /OrbStack evidence required for AC-2/);
  assertNotRecorded(s);
  return s;
}

test("P-1.1 a claim check that exits 1 in the container is recorded as a failed iteration and the lane iterates again", async () => {
  const s = await scenario({ exec: [{ when: "echo AC-1: ok", status: 1 }] });
  const rec = await s.record();
  assert.equal(rec.all_passed, false);
  const lane = s.laneNow();
  assert.equal(lane.iterations, 1);
  assert.equal(lane.status, "checking");
  const row = lane.history.find((h) => h.iter === 1);
  assert.equal(row.all_passed, false);
  assert.equal(row.container_failures.length, 1);
  assert.equal(row.container_failures[0].claim, "AC-1");
  assert.equal(row.container_failures[0].exit_code, 1);
  assert.equal(row.container_failures[0].reason, "check failed (exit 1)");
  assert.deepEqual(row.failing, [{ ac: "AC-1", cmd: JSON.stringify(["echo", "AC-1: ok"]), exit: 1, reason: "check failed (exit 1)" }]);
  const again = await driver.call("assign_lane_iteration", { run_id: s.run.run_id, task_id: "T-1" });
  assert.equal(again.iteration, 2);
});

test("P-1.2 a claim check that exits 0 without its expected line is recorded as failed", async () => {
  const s = await scenario({ exec: [{ when: "echo AC-1: ok", stdout: "something else\n" }] });
  await s.record();
  const row = s.laneNow().history[0];
  assert.equal(s.laneNow().status, "checking");
  assert.equal(row.all_passed, false);
  assert.equal(row.container_failures[0].reason, "expected assertion output absent");
  assert.equal(row.container_failures[0].exit_code, 0);
});

test("P-1.3 a claim check whose output reports that no test ran is recorded as failed", async () => {
  const s = await scenario({ exec: [{ when: "echo AC-1: ok", stdout: "TAP version 13\n1..0\n# tests 0\n# pass 0\n# fail 0\nAC-1: ok\n" }] });
  await s.record();
  const row = s.laneNow().history[0];
  assert.equal(s.laneNow().status, "checking");
  assert.equal(row.all_passed, false);
  assert.equal(row.container_failures[0].reason, "runner reported that no tests executed");
});

test("P-1.4 a manual claim whose newest receipt is a blocked timeout is recorded as failed with no exit code", async () => {
  const s = await manualClaimScenario();
  s.writeReceipt("AC-1", "AC-2", { outcome: "blocked", exit_code: null, reason: TIMEOUT_REASON });
  await s.record();
  const lane = s.laneNow();
  assert.equal(lane.iterations, 1);
  assert.equal(lane.status, "checking");
  const row = lane.history[0];
  assert.equal(row.all_passed, false);
  assert.deepEqual(row.container_failures.map((c) => [c.claim, c.exit_code, c.reason]), [["AC-2", null, TIMEOUT_REASON]]);
  assert.equal(row.failing.find((f) => f.ac === "AC-2").exit, null);
});

test("P-1.5 at the iteration cap a container failure returns the lane and its task", async () => {
  const s = await scenario({ exec: [{ when: "echo AC-1: ok", status: 1 }], params: { lane_iter_cap: 1 } });
  await s.record();
  assert.equal(s.laneNow().status, "returned");
  assert.equal(s.taskNow().status, "returned");
});

test("P-2.1 the next prompt names the failed claim, service, argv, exit code, reason, image and recipe path", async () => {
  const s = await scenario({ exec: [{ when: "echo AC-1: ok", status: 1 }] });
  await s.record();
  const receipt = s.receipts().find((r) => r.claim === "AC-1" && r.outcome === "blocked");
  const image = Object.values(receipt.images).find((i) => i.service === "web").image;
  assert.ok(image);
  const prompt = await s.nextPrompt();
  assert.match(prompt, /Previous attempt \(iteration 1\) passed on the host and failed in the approved environment/);
  for (const text of ["AC-1", "service `web`", JSON.stringify(["echo", "AC-1: ok"]), "exit 1", "check failed (exit 1)", image, path.join(s.repo, ".spec-ralph", "environment.json")])
    assert.ok(prompt.includes(text), `the prompt holds ${text}`);
});

test("P-2.2 what the container printed reaches no receipt and not the next prompt", async () => {
  const CANARY = "SECRET-CANARY-7f3a";
  const s = await scenario({ exec: [{ when: "echo AC-1: ok", status: 1, stdout: `${CANARY}\n`, stderr: `${CANARY}\n` }] });
  await s.record();
  assert.equal(s.laneNow().history[0].container_failures.length, 1);
  for (const receipt of s.receipts()) assert.ok(!JSON.stringify(receipt).includes(CANARY));
  assert.ok(!(await s.nextPrompt()).includes(CANARY));
  assert.ok(!JSON.stringify(s.laneNow()).includes(CANARY));
});

test("P-2.3 two failed claims on two services each get their own entry, with an argv that parses back", async () => {
  const argv1 = ["sh", "-c", "exit 3", "two words"], argv2 = ["echo", "AC-2: ok"];
  const s = await scenario({
    acs: ["AC-1", "AC-2"],
    checks: { "AC-1": check("AC-1", { service: "web", argv: argv1 }), "AC-2": check("AC-2", { service: "api", argv: argv2 }) },
    recipeOverrides: { compose: { services: { web: { build: { context: "." } }, api: { build: { context: "." } } } }, services: ["web", "api"] },
    control: { model: { services: { web: { build: { context: "." } }, api: { build: { context: "." } } } } },
    exec: [{ when: "web sh -c exit 3 two words", status: 3 }, { when: "api echo AC-2: ok", stdout: "not the line\n" }],
  });
  await s.record();
  const failures = s.laneNow().history[0].container_failures;
  assert.deepEqual(failures.map((c) => [c.claim, c.service, c.exit_code, c.reason]), [
    ["AC-1", "web", 3, "check failed (exit 3)"],
    ["AC-2", "api", 0, "expected assertion output absent"],
  ]);
  assert.notEqual(failures[0].image, failures[1].image);
  const prompt = await s.nextPrompt();
  const recipe = path.join(s.repo, ".spec-ralph", "environment.json");
  for (const [failure, argv] of [[failures[0], argv1], [failures[1], argv2]]) {
    const section = prompt.slice(prompt.indexOf("passed on the host and failed in the approved environment"));
    const line = section.split("\n").find((l) => l.startsWith(`- ${failure.claim}:`));
    assert.ok(line, `an entry for ${failure.claim}`);
    for (const text of [`service \`${failure.service}\``, `exit ${failure.exit_code}`, failure.reason, failure.image, recipe]) assert.ok(line.includes(text), `${failure.claim}'s entry holds ${text}`);
    assert.deepEqual(JSON.parse(line.match(/command `(\[.*?\])`, exit /)[1]), argv);
  }
});

test("P-3.1 a deployment that cannot start refuses the record and uses no iteration", async () => {
  const s = await scenario({ exec: [{ when: "echo AC-1: ok", stdout: "AC-1: ok\n" }] });
  s.docker.setControl({ exec: [{ when: "echo AC-1: ok", stdout: "AC-1: ok\n" }], fail: { up: { status: 1, stderr: "no space left on device\n" } } });
  assert.match(await refused(s.record()), /OrbStack verification blocked/);
  assertNotRecorded(s);
});

test("P-3.2 a claim whose service has no healthy container refuses the record and leaves no receipt", async () => {
  const s = await scenario({ exec: [{ when: "echo AC-1: ok", stdout: "AC-1: ok\n" }] });
  s.docker.setControl({ exec: [{ when: "echo AC-1: ok", stdout: "AC-1: ok\n" }], ps: [{ ID: "c-web", Service: "web", State: "exited", Health: "" }] });
  assert.match(await refused(s.record()), /OrbStack verification blocked/);
  assertNotRecorded(s);
  assert.deepEqual(s.receipts().filter((r) => r.claim === "AC-1"), []);
});

test("P-3.3 a failed automatic claim beside a manual claim with no receipt is refused, naming the manual claim", async () => {
  const s = await scenario({
    acs: ["AC-1", "AC-2"], checks: { "AC-1": check("AC-1") }, manual: { "AC-2": "run the procedure for AC-2" },
    exec: [{ when: "echo AC-1: ok", status: 1 }],
  });
  const message = await refused(s.record());
  assert.match(message, /OrbStack evidence required/);
  assert.match(message, /AC-2/);
  assertNotRecorded(s);
});

test("P-3.4 a claim whose only receipt comes from another recipe is refused with the recipe message", async () => {
  const s = await manualClaimScenario();
  s.writeReceipt("AC-1", "AC-2", { outcome: "verified", environment_sha256: "0".repeat(64) });
  assert.match(await refused(s.record()), /AC-2.*not started from the approved recipe/);
  assertNotRecorded(s);
});

test("P-3.5 a claim check that passes in the container sends the lane to attestation with its receipt", async () => {
  const s = await scenario({ exec: [{ when: "echo AC-1: ok", stdout: "AC-1: ok\n" }] });
  const rec = await s.record();
  assert.equal(rec.all_passed, true);
  assert.match(rec.runtime_evidence["AC-1"], /^E-[0-9a-f]{32}$/);
  assert.equal(s.laneNow().status, "attesting");
  assert.equal(s.laneNow().history[0].container_failures, undefined);
});

test("P-3.6 a manual claim whose newest receipt is contradicted is refused", async () => {
  const s = await manualClaimScenario();
  s.writeReceipt("AC-1", "AC-2", { outcome: "contradicted" });
  assert.match(await refused(s.record()), /OrbStack evidence required for AC-2/);
  assertNotRecorded(s);
});

test("P-3.7 a task whose only claim is manual and has no receipt is refused, with nothing recorded", async () => {
  const s = await scenario({ checks: {}, manual: { "AC-1": "run the procedure for AC-1" } });
  assert.match(await refused(s.record()), /OrbStack evidence required for AC-1/);
  assertNotRecorded(s);
  assert.deepEqual(s.receipts(), []);
});
