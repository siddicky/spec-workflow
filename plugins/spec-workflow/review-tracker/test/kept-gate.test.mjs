// Wave gate behaviours kept from the former suite: one gate run per build, evidence for a must-fix, its repair task, the wave cap.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { builds, refusal, write } from "./helpers/kept.mjs";

const env = setupTestEnv("rt-kept-gate-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const B = builds(env, tools);
const CURL = ["curl", "-s", "http://localhost:4000/x"];
let b, gate, finding, adoptedOn, line;
const shows = (text) => (line = text, b.docker.setControl({ model: { services: { web: { build: { context: "." } } } }, exec: [{ when: CURL.join(" "), stdout: `${line}\n` }] }));
const G = (tool, args = {}) => tools[tool].run({ run_id: gate.gate_run_id, ...args });
// a receipt for `claim` on the gated revision, or on a lane of the build
const receipt = async (claim, target = {}, verdict = "verified") => {
  const run_id = target.lane_id ? b.id : gate.gate_run_id;
  const { deployment_id } = await tools.start_deployment.run({ run_id, ...target });
  try { return await tools.run_claim_check.run({ run_id, deployment_id, claim, service: "web", argv: CURL, expected: line, verdict, observation: "fixture", level: "unit" }); }
  finally { await tools.stop_deployment.run({ run_id, deployment_id }); }
};
const reviewLanes = async () => {
  for (const lane of gate.gate_lanes) {
    const prompt = path.join(b.dir, `gate-${gate.cycle}-${lane.lane}.md`);
    write(prompt, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
    const a = await G("assign_task", { lane: lane.lane, prompt_file: prompt });
    write(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\nVERDICT: SHIP\n`);
    await G("record_result", { lane: lane.lane, exit_code: 0 });
  }
};

before(async () => {
  b = await B.build({ steps: [{}], params: { wave_cap: 1 } });
  shows("price shown: 900");
  await b.route("T-1");
  await b.land("T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await b.merge();
});

test("opening the gate twice gives the same gate run, also when its id was lost before it was saved", async () => {
  gate = await b.call("open_wave_gate");
  assert.equal((await b.call("open_wave_gate")).gate_run_id, gate.gate_run_id);
  b.edit((s) => { s.gate_run_id = null; });
  assert.equal((await b.call("open_wave_gate")).gate_run_id, gate.gate_run_id);
  assert.equal(gate.snapshot, b.state().waves[0].merge.head_sha);
});

test("a gate whose reviewers have not answered is recorded HELD and creates no task", async () => {
  const r = await b.call("record_wave_gate");
  assert.equal(r.gate, "HELD");
  assert.match(r.reasons[0], /not final this cycle/);
  assert.deepEqual(r.new_tasks, []);
  assert.match(await b.refused("close_impl_run", { outcome: "complete" }), /HELD, not OPEN/);
});

test("a gate must-fix is adopted only on a receipt taken for that finding on the gated revision", async () => {
  await reviewLanes();
  finding = await G("ledger_add", { severity: "MAJOR", description: "wrong price", lane: gate.gate_lanes[0].lane, scope_kind: "requirement", scope_ref: "AC-1", trigger: "a fan opens checkout", consequence: "wrong price", evidence: "seen" });
  const adopt = (evidence) => G("adjudicate", { finding_id: finding.id, disposition: "ADOPTED", ...(evidence ? { evidence } : {}) });
  assert.match(await refusal(() => adopt()), /needs verified OrbStack evidence/);
  assert.match(await refusal(() => adopt("I read the file")), /cites no E- id/);
  const other = await receipt("AC-1");
  assert.match(await refusal(() => adopt(other.evidence_id)), /AC-1/);
  adoptedOn = (await receipt(finding.id)).evidence_id;
  assert.equal((await adopt(adoptedOn)).disposition, "ADOPTED");
});

test("recording the gate makes one repair task per adopted finding, and recording it again makes no other", async () => {
  const r = await b.call("record_wave_gate");
  assert.deepEqual([r.gate, r.adopted, r.new_tasks.length], ["HELD", [finding.id], 1]);
  const t = b.state().tasks.at(-1);
  assert.deepEqual([t.source, t.finding_ids, t.status], ["gate-finding", [finding.id], "pending"]);
  assert.deepEqual((await b.call("record_wave_gate")).new_tasks, []);
  assert.equal(b.state().tasks.length, 2);
});

test("at the wave cap only the cap's close is offered; raising the cap lets the repair run, land and open the gate to a complete close", async () => {
  const repair = b.state().tasks.at(-1).id;
  assert.match(await b.refused("route_wave", { candidates: [repair] }), /wave cap 1 reached/);
  assert.deepEqual((await b.status()).next, ["close_impl_run outcome=wave_cap"]);
  await b.call("set_wave_cap", { wave_cap: 2, reason: "one repair wave" });
  assert.match(await b.refused("close_impl_run", { outcome: "wave_cap" }), /wave 1 < cap 2/);
  assert.match(await b.refused("set_wave_cap", { wave_cap: 0, reason: "x" }), /wave_cap/);
  await b.route(repair);
  await assert.rejects(b.iterate(repair, "echo 900 > src/price.txt"), new RegExp(`OrbStack evidence required for ${repair} on lane:`));
  const lane_id = b.laneOf(repair).id;
  assert.equal(b.lane(lane_id).iterations, 0, "the refused record used no iteration");
  await receipt(repair, { lane_id });
  assert.equal((await b.call("record_lane_iteration", { lane_id })).lane_status, "attesting");
  const at = await b.call("assign_lane_attest", { lane_id });
  assert.match(fs.readFileSync(at.prompt_file, "utf8"), /wrong price/);
  write(at.output_file, `ATTEST ${repair}: FIXED — the price is right\n`);
  await b.call("record_lane_attest", { lane_id });
  await b.merge();
  gate = await b.call("open_wave_gate");
  assert.equal(gate.snapshot, b.state().waves[1].merge.head_sha);
  assert.match(JSON.stringify(gate.carried_findings), new RegExp(finding.id));
  assert.equal((await b.call("record_wave_gate")).gate, "HELD", "the fix has not been attested on the gate run");
  await reviewLanes();
  const attest = (evidence) => G("attest", { lane: gate.gate_lanes[0].lane, attestations: [{ finding_id: finding.id, stance: "FIXED", evidence }] });
  const still = await receipt(finding.id);
  assert.match(await refusal(() => attest(still.evidence_id)), /this call needs a contradicted receipt/);
  await G("adjudicate", { finding_id: finding.id, disposition: "ADOPTED", cycle_fixed: gate.cycle, force: true, note: "fix landed", evidence: adoptedOn });
  shows("price shown: 700");
  const gone = await receipt(finding.id, {}, "contradicted");
  await attest(gone.evidence_id);
  const r = await b.call("record_wave_gate");
  assert.equal(r.gate, "OPEN", JSON.stringify(r));
  const closed = await b.call("close_impl_run", { outcome: "complete" });
  assert.equal(closed.outcome, "complete");
});
