// The gate never opens on a must-fix nobody decided, or on a CRITICAL attested on another revision than the gated one.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const env = setupTestEnv("rt-gate-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const { defectOf, gateHolds, rebaseCarried } = await import("../server/gate-model.mjs");

let n = 0;
async function start(extra = {}) {
  const dir = path.join(env.root, `run-${++n}`);
  fs.mkdirSync(dir);
  const { run_id } = await tools.create_run.run({ name: `gate-${n}`, lanes: ["claude", "codex"].map((lane) => ({ lane, role: "discover" })), base_dir: dir, confirmation_scope: "full", review_contract_version: 0, snapshot: "s1", ...extra });
  const call = (tool, args = {}) => tools[tool].run({ run_id, ...args });
  const review = async () => {
    for (const lane of ["claude", "codex"]) {
      const prompt_file = path.join(dir, `${lane}.md`);
      fs.writeFileSync(prompt_file, "review");
      const task = await call("assign_task", { lane, prompt_file });
      fs.writeFileSync(task.output_file, "VERDICT: SHIP\n");
      await call("record_result", { lane, exit_code: 0 });
    }
  };
  const report = (lane, extra2 = {}) => call("ledger_add", { severity: "CRITICAL", description: "d", evidence: "e", lane, ...extra2 });
  const variant = (id) => call("register_variant", { variant_id: id, mechanism: `m-${id}`, falsifier: { observable: "o", kills_after: 1 }, payload: `payload ${id}` });
  return { call, review, report, variant };
}

for (const how of ["duplicate_of", "link_duplicate"])
  test(`campaign: a CRITICAL reported on the variant under review by ${how} onto an older variant's finding holds the gate`, async () => {
    const r = await start({ cycle_scope: "variant" });
    await r.variant("v1");
    const f = await r.report("claude");
    await r.call("adjudicate", { finding_id: f.id, disposition: "ADJUDICATED-INVALID", note: "n" });
    await r.variant("v2");
    await r.review();
    if (how === "duplicate_of") await r.report("codex", { duplicate_of: f.id });
    else await r.call("link_duplicate", { finding_id: (await r.report("codex")).id, duplicate_of: f.id, force: true });
    const g = await r.call("gate_status");
    assert.equal(g.gate, "HELD");
    assert.deepEqual(g.unadjudicated_must_fix, [f.id]);
    assert.ok(["apply_consensus", "adjudicate", "assign_task"].includes((await r.call("next_action")).now[0].tool));
    await r.call("adjudicate", { finding_id: f.id, disposition: "ADJUDICATED-INVALID", force: true, note: "again" });
    assert.equal((await r.call("gate_status")).gate, "OPEN");
  });

test("campaign: an older variant's own open finding does not hold the variant under review", async () => {
  const r = await start({ cycle_scope: "variant" });
  await r.variant("v1");
  await r.report("claude");
  await r.variant("v2");
  await r.review();
  assert.equal((await r.call("gate_status")).gate, "OPEN");
});

for (const cycle_fixed of [1, 2, 3])
  test(`a CRITICAL fix recorded in cycle 2 as cycle_fixed=${cycle_fixed} must be attested on the gated revision`, async () => {
    const r = await start({ cycle_cap: 5 });
    await r.review();
    const f = await r.report("claude");
    await r.call("next_cycle", { snapshot: "s2" });
    await r.call("adjudicate", { finding_id: f.id, disposition: "ADOPTED", evidence: "e", cycle_fixed });
    const attest = (snapshot) => r.call("attest", { lane: "codex", force: true, attestations: [{ finding_id: f.id, stance: "FIXED", evidence: "e", snapshot }] });
    await attest("s2");
    await r.review();
    assert.equal((await r.call("gate_status", { snapshot: "s3" })).gate, "HELD");
    assert.deepEqual((await r.call("next_action")).now[0].args.finding_ids, [f.id]);
    await attest("s3");
    assert.equal((await r.call("gate_status")).gate, "OPEN");
  });

test("a fix event with no recorded cycle (an older ledger) is judged by its cycle_fixed, and a carried one moves with its finding", () => {
  const ledger = (event) => ({ cycle: 2, cycle_cap: 5, snapshots: { 2: "s2" }, lanes: {}, findings: [{ id: "F-001", severity: "CRITICAL", lane: "claude", cycle_added: 1, seq: 1, disposition: "ADOPTED", adjudicated_seq: 2, fix_log: [{ seq: 3, ...event }], attestations: [{ lane: "codex", stance: "FIXED", seq: 4, cycle: 2, snapshot: "s1" }], independent_reports: [] }] });
  const stale = (event) => gateHolds(ledger(event)).stale_critical.length;
  assert.equal(stale({ cycle: 1 }), 0);
  assert.equal(stale({ cycle: 2 }), 1);
  assert.equal(stale({ cycle: 1, recorded: 2 }), 1);
  const [f] = ledger({ cycle: 1, recorded: 2 }).findings;
  rebaseCarried(f, -3, -10);
  assert.equal(defectOf({ cycle: 1, findings: [f] }, "F-001").fix.recorded, -1);
});
