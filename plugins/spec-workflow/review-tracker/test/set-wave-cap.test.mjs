// set_wave_cap: no tool raised wave_cap on an open run (create_impl_run's resume only updates replan_after and unattended),
// so AC-14 hand-edited tracker.json to go from 8 to 10. The cap is raised with a reason and an event, and never lowered
// below the current wave.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, read } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-wave-cap-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, { REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir, REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions") });
const { tools } = await import("../server/review-tracker.mjs");
installFakeDocker(root, { exec: execRules([...claimsOf({ steps: 2 }), "P-1.1", "P-2.1"]) });
const D = drivers(tools);

test("set_wave_cap raises a reached cap with a reason and an event, and refuses a cap below the current wave", async () => {
  const repo = makeRepo(root, "cap", { stateDir });
  const run = await createNewRulesBuild(tools, root, { name: "cap", repo, plan_opts: { steps: 2 }, params: { wave_cap: 1 } });
  assert.equal(read(run.state_file).wave_cap, 1);
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(run, lane.lane_id, "T-1");
  await D.merge(run);
  await D.call("open_wave_gate", { run_id: run.run_id });
  D.gateOpen(run);
  await assert.rejects(async () => D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] }), /wave cap 1 reached/);

  assert.throws(() => tools.set_wave_cap.run({ run_id: run.run_id, wave_cap: 3 }), /reason must be a non-empty string/);
  assert.throws(() => tools.set_wave_cap.run({ run_id: run.run_id, wave_cap: 51, reason: "x" }), /from 1 through 50/);
  const raised = tools.set_wave_cap.run({ run_id: run.run_id, wave_cap: 3, reason: "two more waves for the gate fixes", by: "Sid" });
  assert.equal(raised.changed, true);
  assert.deepEqual({ from: raised.change.from, to: raised.change.to, by: raised.change.by }, { from: 1, to: 3, by: "Sid" });
  let s = read(run.state_file);
  assert.equal(s.wave_cap, 3);
  assert.equal(s.wave_cap_changes.length, 1);
  assert.ok(s.events.some((e) => /wave_cap 1 -> 3 by Sid: two more waves for the gate fixes/.test(e.what ?? e)));
  assert.ok(s.gate_run_id, "a gate run exists");
  assert.ok(tools.get_run.run({ run_id: s.gate_run_id }).cycle_cap >= 9, "the gate's cycle cap follows");

  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  assert.equal(read(run.state_file).wave, 2);
  assert.throws(() => tools.set_wave_cap.run({ run_id: run.run_id, wave_cap: 1, reason: "x" }), /wave_cap 1 is below the current wave 2/);
  assert.equal(tools.set_wave_cap.run({ run_id: run.run_id, wave_cap: 2, reason: "back to what we need" }).changed, true);
  assert.equal(tools.set_wave_cap.run({ run_id: run.run_id, wave_cap: 2, reason: "again" }).changed, false);
  s = read(run.state_file);
  assert.equal(s.wave_cap, 2);
  assert.equal(s.wave_cap_changes.length, 2);
});
