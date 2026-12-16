// replace_finding_check's base shape: a verified receipt on the original base that shows the defect, and a verified
// receipt of the same procedure that passes on the current merged head or on the task's own lane head. A done task's
// check needs no receipt on its adoption source (AC-14 F-030), and with a lane receipt the swap is allowed mid-wave, so a
// broken check that blocks its own fix can be replaced (AC-14 F-018). The base and lane observations are written into
// the receipt store as fixtures; the merged-head receipt is a real one taken through the fake docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, read, write } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-replace-base-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, { REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir, REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions") });
const { tools } = await import("../server/review-tracker.mjs");
const CLAIMS = claimsOf({ steps: 2 });
const dock = installFakeDocker(root, { exec: execRules([...CLAIMS, "P-1.1", "P-2.1"]) });
const D = drivers(tools);

// a copy of a real receipt, moved to another source / target / observation
function fixtureReceipt(runId, from, patch) {
  const id = `E-${crypto.randomBytes(16).toString("hex")}`;
  write(path.join(stateDir, "orbstack", runId, `${id}.json`), { ...from, ...patch, evidence_id: id, run_id: runId });
  return id;
}
const decision = (run, task, finding, baseline, fixed) => ({ run_id: run.run_id, task_id: task, finding_id: finding, expected_revision: read(run.state_file).revision,
  reason: "the adopted probe can never print its line", decision_ref: "fixture ruling", baseline_receipt: baseline, fixed_receipt: fixed });

test("a done task's check is swapped on a base receipt; a lane-head receipt swaps a check mid-wave; the rule still holds", async () => {
  const repo = makeRepo(root, "swap", { stateDir });
  const run = await createNewRulesBuild(tools, root, { name: "swap", repo, plan_opts: { steps: 2 } });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane: lane1 } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(run, lane1.lane_id, "T-1");
  await D.merge(run);
  const gateId = (await D.call("open_wave_gate", { run_id: run.run_id })).gate_run_id;
  const add = (d) => D.call("ledger_add", { run_id: gateId, severity: "MAJOR", description: d, scope_kind: "requirement", scope_ref: "AC-1", trigger: "GET /", consequence: "wrong", evidence: "fixture" });
  const f1 = await add("done task's finding");
  const f2 = await add("open task's finding");
  dock.setControl({ exec: [...execRules([...CLAIMS, "P-1.1", "P-2.1", f1.id, f2.id]), { when: "echo fixed", stdout: "fixed\n" }] });
  const dep = await tools.start_deployment.run({ run_id: gateId });
  const take = (claim, argv, expected) => tools.run_claim_check.run({ run_id: gateId, deployment_id: dep.deployment_id, claim, service: "web", argv, expected, observation: "fixture" });
  const adopt1 = await take(f1.id, ["echo", `${f1.id}: ok`], `${f1.id}: ok`);
  const adopt2 = await take(f2.id, ["echo", `${f2.id}: ok`], `${f2.id}: ok`);
  const merged1 = await take(f1.id, ["echo", "fixed"], "fixed");
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep.deployment_id });
  for (const [f, r] of [[f1, adopt1], [f2, adopt2]]) await D.call("adjudicate", { run_id: gateId, finding_id: f.id, disposition: "ADOPTED", evidence: r.evidence_id });
  D.gateOpen(run);

  let s = read(run.state_file);
  const base = s.base_sha;
  const t1 = s.tasks.find((t) => t.id === "T-1");
  assert.equal(t1.status, "done");
  t1.finding_ids = [f1.id];
  s.tasks.find((t) => t.id === "T-2").finding_ids = [f2.id];
  write(run.state_file, s);
  const m1 = read(path.join(stateDir, "orbstack", gateId, `${merged1.evidence_id}.json`));
  const onBase = (from, expected, claim) => fixtureReceipt(gateId, from, { claim, expected, outcome: "verified", source: { heads: { ".": base }, digest: "base" } });

  // done task (F-030 shape): no receipt on the adoption source, a base receipt instead
  const base1 = onBase(m1, "broken", f1.id);
  const done = await D.call("replace_finding_check", decision(run, "T-1", f1.id, base1, merged1.evidence_id));
  assert.equal(done.finding_id, f1.id);
  assert.ok(read(run.state_file).merge_checks.some((c) => c.ac === f1.id && /grep -Fx -- 'fixed'/.test(c.cmd)), "the done task's merge check is the new procedure");

  // refused: the baseline not on the base, and two receipts with the same observation
  const notBase = fixtureReceipt(gateId, m1, { expected: "broken", source: { heads: { ".": "f".repeat(40) }, digest: "x" } });
  await assert.rejects(async () => D.call("replace_finding_check", decision(run, "T-1", f1.id, notBase, merged1.evidence_id)), /was not taken on the original base/);
  const sameObs = onBase(m1, "fixed", f1.id);
  await assert.rejects(async () => D.call("replace_finding_check", decision(run, "T-1", f1.id, sameObs, merged1.evidence_id)), /must observe different lines/);

  // mid-wave (F-018 shape): wave 2 routes T-2, its lane returns a head; the fix is shown on that lane head
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const { lane: lane2 } = await D.iterate(run, "T-2", "mkdir -p src && echo 2 > src/f2.txt");
  s = read(run.state_file);
  const l2 = s.lanes.find((l) => l.id === lane2.lane_id);
  assert.ok(!s.waves.at(-1).merge, "wave 2 has no merge yet");
  const laneFixed = fixtureReceipt(run.run_id, m1, { claim: f2.id, expected: "fixed", outcome: "verified", target: `lane:${l2.id}:1`, source: { heads: { ".": l2.last_head_sha }, digest: "lane" } });
  const base2 = onBase(m1, "broken", f2.id);
  // a receipt on some other head is refused
  const elsewhere = fixtureReceipt(run.run_id, m1, { claim: f2.id, expected: "fixed", outcome: "verified", target: "lane:L-99:1", source: { heads: { ".": "e".repeat(40) }, digest: "y" } });
  await assert.rejects(async () => D.call("replace_finding_check", decision(run, "T-2", f2.id, base2, elsewhere)), /neither on the current merged head nor on the last head of T-2.s latest lane/);
  const mid = await D.call("replace_finding_check", decision(run, "T-2", f2.id, base2, laneFixed));
  assert.equal(mid.finding_id, f2.id);
  assert.ok(read(run.state_file).tasks.find((t) => t.id === "T-2").local_checks.some((c) => c.ac === f2.id && /grep -Fx -- 'fixed'/.test(c.cmd)));
});
