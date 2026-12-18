// A finding check (F-NNN) or a bare command check has no runtime.checks entry: its receipt comes from run_claim_check by
// hand. Once a recorded lane iteration or wave merge cites a verified receipt for such a claim, a later lane iteration or
// merge replays that receipt's definition in the same deployment as its automatic checks, so the new target gets its own
// fresh receipt without another start_deployment + run_claim_check round (slack-relay build, 2026-12-17: F-002 and F-006
// refused on every lane iteration and merge). A replay that fails is a failed lane iteration; at a merge the record is
// refused naming the failed receipt, as for any automatic check. A verified receipt no record cited is never replayed,
// and a claim with no cited receipt is still refused, with start_deployment first in next_action.
//
// Every container answer comes from the fake docker's exec rules; nothing here starts a real container.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText,
  drivers, receiptsOf, read, write, refused,
} from "./helpers/realign.mjs";

const root = tmpRoot("rt-finding-replay-");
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

const check = (claim) => ({ service: "web", argv: ["echo", `${claim}: ok`], expected: `${claim}: ok`, observation: `${claim} holds` });
const AC1 = { when: "echo AC-1: ok", stdout: "AC-1: ok\n" };
const F1_OK = { when: "echo F-001: ok", stdout: "F-001: ok\n" };
const F1_FAILS = { when: "echo F-001: ok", status: 1 };
let scenarios = 0;

// T-1 carries AC-1 (automatic) and the finding check F-001 (no runtime.checks entry, as record_wave_gate leaves it).
// Its lane's first iteration has run, not yet recorded.
async function scenario({ exec = [AC1, F1_OK] } = {}) {
  const dir = path.join(root, `s${++scenarios}`);
  fs.mkdirSync(dir);
  const docker = installFakeDocker(dir, { exec });
  const repo = makeRepo(dir, "repo", { stateDir });
  const plan = path.join(dir, "build.plan.md");
  write(plan, planText({ steps: 1 }));
  const run = await createNewRulesBuild(tools, dir, { repo, plan, runtime: { checks: { "AC-1": check("AC-1") } } });
  await driver.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const st = read(run.state_file);
  st.tasks.find((t) => t.id === "T-1").local_checks.push({ ac: "F-001", cmd: "test -f src/f1.txt" });
  write(run.state_file, st);
  const iterate = async (n) => {
    const lane = await driver.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
    const ran = spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", timeout: 120000, env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: `mkdir -p src && echo ${n} > src/f1.txt` } });
    assert.equal(ran.status, 0, ran.stderr);
    return lane;
  };
  const lane = await iterate(1);
  const record = () => driver.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  const state = () => read(run.state_file);
  const laneNow = () => state().lanes.find((l) => l.id === lane.lane_id);
  const receipts = () => receiptsOf(stateDir, run.run_id);
  // a verified F-001 receipt as run_claim_check leaves it: on the lane's current target and source unless `changes` moves it
  const manualReceipt = (changes = {}) => {
    const model = receipts().filter((r) => r.claim === "AC-1").sort((a, b) => a.finished_at.localeCompare(b.finished_at)).at(-1);
    assert.ok(model, "the AC-1 receipt to model F-001's on");
    const receipt = { ...model, ...check("F-001"), claim: "F-001", evidence_id: "E-" + crypto.randomBytes(16).toString("hex"),
      finished_at: new Date(Date.now() + 1000).toISOString(), outcome: "verified", exit_code: 0, ...changes };
    write(path.join(stateDir, "orbstack", run.run_id, `${receipt.evidence_id}.json`), receipt);
    return receipt;
  };
  // iteration 1 recorded on a hand-taken F-001 receipt, which its row cites
  const firstIterationOnManualReceipt = async () => {
    assert.match(await refused(record()), /OrbStack evidence required for F-001/);
    const manual = manualReceipt();
    const rec = await record();
    assert.equal(rec.all_passed, true);
    assert.equal(laneNow().history.at(-1).runtime_evidence["F-001"], manual.evidence_id);
    return manual;
  };
  const freshF1 = (except) => receipts().filter((r) => r.claim === "F-001" && r.evidence_id !== except);
  return { run, lane, docker, record, iterate, laneNow, state, receipts, manualReceipt, firstIterationOnManualReceipt, freshF1 };
}

test("a claim with no receipt is refused, and next_action starts the deployment before the run_claim_check entries", async () => {
  const s = await scenario();
  let err;
  try { await s.record(); } catch (e) { err = e; }
  assert.ok(err, "record_lane_iteration is refused");
  assert.match(err.message, /OrbStack evidence required for F-001/);
  const actions = err.nextAction;
  assert.ok(Array.isArray(actions), "the refusal carries next_action");
  assert.equal(actions[0].tool, "start_deployment");
  assert.deepEqual(actions[0].args, { run_id: s.run.run_id, lane_id: s.lane.lane_id });
  assert.deepEqual(actions.slice(1).map((a) => [a.tool, a.args.claim]), [["run_claim_check", "F-001"]]);
  assert.equal(s.laneNow().iterations, 0);
});

test("the next lane iteration replays the cited receipt in its own deployment and records a fresh receipt", async () => {
  const s = await scenario();
  const manual = await s.firstIterationOnManualReceipt();
  await driver.attest(s.run, s.lane.lane_id, "T-1", "NOT-FIXED");
  await s.iterate(2);
  const rec = await s.record();
  assert.equal(rec.all_passed, true);
  const fresh = s.freshF1(manual.evidence_id);
  assert.equal(fresh.length, 1, "one new F-001 receipt");
  assert.equal(fresh[0].outcome, "verified");
  assert.equal(fresh[0].replayed_from, manual.evidence_id);
  assert.notEqual(fresh[0].target, manual.target);
  assert.notDeepEqual(fresh[0].source, manual.source);
  assert.deepEqual(fresh[0].argv, manual.argv);
  const row = s.laneNow().history.at(-1);
  assert.equal(row.iter, 2);
  assert.equal(row.runtime_evidence["F-001"], fresh[0].evidence_id, "the row cites the fresh receipt, not the cited one");
  // AC-1's automatic check and the F-001 replay share one deployment
  const ac1 = s.receipts().filter((r) => r.claim === "AC-1" && r.target === fresh[0].target);
  assert.equal(ac1.at(-1).deployment_id, fresh[0].deployment_id);
});

test("a replay that fails at the next lane iteration is a failed iteration", async () => {
  const s = await scenario();
  await s.firstIterationOnManualReceipt();
  await driver.attest(s.run, s.lane.lane_id, "T-1", "NOT-FIXED");
  s.docker.setControl({ exec: [AC1, F1_FAILS] });
  await s.iterate(2);
  const rec = await s.record();
  assert.equal(rec.all_passed, false);
  const row = s.laneNow().history.at(-1);
  assert.equal(row.container_failures.length, 1);
  assert.equal(row.container_failures[0].claim, "F-001");
});

test("the wave merge replays the cited receipt on the merged head", async () => {
  const s = await scenario();
  const manual = await s.firstIterationOnManualReceipt();
  await driver.attest(s.run, s.lane.lane_id, "T-1", "FIXED");
  await driver.merge(s.run);
  const merge = s.state().waves.at(-1).merge;
  const id = merge.runtime_evidence["F-001"];
  assert.ok(id, "the merge cites an F-001 receipt");
  const fresh = s.receipts().find((r) => r.evidence_id === id);
  assert.equal(fresh.replayed_from, manual.evidence_id);
  assert.match(fresh.target, /^merge:/);
});

test("a replay that fails at the wave merge refuses the record and names the failed receipt", async () => {
  const s = await scenario();
  await s.firstIterationOnManualReceipt();
  await driver.attest(s.run, s.lane.lane_id, "T-1", "FIXED");
  s.docker.setControl({ exec: [AC1, F1_FAILS] });
  const err = await refused(driver.merge(s.run));
  assert.match(err, /OrbStack evidence required for F-001 on merge:\S+: its newest receipt E-[0-9a-f]{32} is blocked/);
  assert.match(err, /a replay of E-/);
  assert.doesNotMatch(err, /run_claim_check for each pending claim/, "a claim whose check ran and failed is not asked for again as if it had no receipt");
});

test("a verified receipt no recorded iteration or merge cited is never replayed", async () => {
  const s = await scenario();
  assert.match(await refused(s.record()), /OrbStack evidence required for F-001/);
  // taken by hand on an earlier target (a replacement baseline, a stray check): no row cites it
  s.manualReceipt({ target: "lane:L-1:an-earlier-attempt", source: { heads: { ".": "0".repeat(40) }, digest: "0".repeat(64) }, finished_at: new Date(Date.now() - 60000).toISOString() });
  assert.match(await refused(s.record()), /OrbStack evidence required for F-001/);
  assert.equal(s.receipts().filter((r) => r.claim === "F-001" && r.replayed_from).length, 0);
});

test("a claim with a manual procedure is never replayed", async () => {
  const s = await scenario();
  await s.firstIterationOnManualReceipt();
  const st = s.state();
  st.runtime.manual_checks = { ...(st.runtime.manual_checks ?? {}), "F-001": "run the F-001 procedure by hand" };
  write(s.run.state_file, st);
  await driver.attest(s.run, s.lane.lane_id, "T-1", "NOT-FIXED");
  await s.iterate(2);
  assert.match(await refused(s.record()), /OrbStack evidence required for F-001/);
});
