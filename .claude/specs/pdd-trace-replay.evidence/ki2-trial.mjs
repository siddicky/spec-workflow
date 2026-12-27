import fs from "node:fs"; import path from "node:path";
const T = "../../../plugins/spec-workflow/review-tracker";
const { setupTestEnv } = await import(T + "/test/helpers/env.mjs");
const H = await import(T + "/test/helpers/realign.mjs");
process.env.REVIEW_TRACKER_REX = "0";
const env = setupTestEnv("drv-ki2-");
const { tools } = await import(T + "/server/review-tracker.mjs");
const D = H.drivers(tools);
const t = {}; const clock = async (k, f) => { const a = performance.now(); try { return await f(); } finally { (t[k] ??= []).push(Math.round(performance.now() - a)); } };
const rules = H.execRules(["AC-1", "AC-2"]);
const dock = H.installFakeDocker(env.root, { model: { services: { web: { build: { context: "." } } } }, exec: rules });
const ex = (n) => { const p = path.join(env.root, `ex${n}.sh`); H.write(p, `#!/bin/sh\nmkdir -p src\necho v > src/f${n}.txt\ngit add -A\ngit -c commit.gpgsign=false commit -qm f${n}\n`); fs.chmodSync(p, 0o755); return p; };
const say = (...a) => console.log(...a);
const wave = async (run, task, n) => {
  await clock("route", () => D.call("route_wave", { run_id: run.run_id, candidates: [task] }));
  const { lane } = await clock("iterate", () => D.iterate(run, task, ex(n)));
  await clock("attest", () => D.attest(run, lane.lane_id, task));
  await clock("merge", () => D.merge(run));
  return clock("open", () => D.call("open_wave_gate", { run_id: run.run_id }));
};
const claim = { scope_kind: "requirement", scope_ref: "AC-1", trigger: "GET /", consequence: "no body", evidence: "ran it" };
const receipt = (run_id, id) => clock("receipt", async () => {
  const printed = `${id}: wrong`; const argv = ["node", "probe.mjs", id];
  dock.setControl({ model: { services: { web: { build: { context: "." } } } }, exec: [{ when: argv.join(" "), stdout: printed + "\n" }, ...rules] });
  const { deployment_id } = await D.call("start_deployment", { run_id });
  const r = await D.call("run_claim_check", { run_id, deployment_id, claim: id, verdict: "verified", service: "web", argv, expected: printed, observation: printed });
  await D.call("stop_deployment", { run_id, deployment_id }); return r.evidence_id;
});
const reviews = async (gate) => clock("reviews", async () => { for (const lane of gate.gate_lanes ?? []) {
  const p = path.join(env.root, `p-${gate.cycle}-${lane.lane}.md`); H.write(p, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
  const a = await D.call("assign_task", { run_id: gate.gate_run_id, lane: lane.lane, prompt_file: p });
  H.write(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\nVERDICT: SHIP\n`);
  await D.call("record_result", { run_id: gate.gate_run_id, lane: lane.lane, exit_code: 0 }); } });
const tryit = async (k, f) => { try { const r = await clock(k, f); return r; } catch (e) { say("REFUSED", k, e.message.slice(0, 260)); return null; } };
try {
  const repo = H.makeRepo(env.root, "r", { stateDir: env.stateDir });
  const run = await clock("create", () => H.createNewRulesBuild(tools, env.root, { name: "b", repo, plan_opts: { steps: 2 }, params: { monotonic_gate: true } }));
  let gate = await wave(run, "T-1", 1); const g = gate.gate_run_id; say("gate", gate.cycle, gate.gate_scope, (gate.gate_lanes ?? []).map((l) => l.lane));
  const add = (cls, extra = {}) => D.call("ledger_add", { run_id: g, severity: "MAJOR", description: `d ${Math.random()}`, lane: "codex", ...claim, ...(cls === "hardening" ? { test_hardening: true } : {}), ...extra });
  const f1 = await tryit("ledger_add hardening", () => add("hardening")); say(f1);
  const f2 = await tryit("ledger_add production", () => add("production"));
  const rr = await tryit("re-report", async () => add("hardening", { duplicate_of: f1.id, lane: "claude-blind", evidence: await receipt(g, f1.id) })); say(rr && Object.keys(rr));
  await reviews(gate);
  const w1 = await tryit("record_wave_gate", () => D.call("record_wave_gate", { run_id: run.run_id })); say(JSON.stringify(w1)?.slice(0, 700));
  const st = await D.call("get_run", { run_id: g }); say(JSON.stringify(st.findings.map((f) => ({ id: f.id, sev: f.severity, th: f.test_hardening, cyc: f.cycle_added, seq: f.seq, st: f.capped_settled, reps: f.independent_reports?.map((r) => [r.cycle, r.seq, r.severity, r.test_hardening]) }))));
  gate = await tryit("wave2", () => wave(run, "T-2", 2)); say("cycle", gate?.cycle, gate?.gate_scope);
  if (gate) {
    const f3 = await tryit("ledger_add c2", () => add("production"));
    say(JSON.stringify(await tryit("link f3->f1", () => D.call("link_duplicate", { run_id: g, finding_id: f3.id, duplicate_of: f1.id, reason: "same root cause" })))?.slice(0, 300));
    say(JSON.stringify(await tryit("link self", () => D.call("link_duplicate", { run_id: g, finding_id: f1.id, duplicate_of: f1.id, reason: "x" })))?.slice(0, 300));
    say(JSON.stringify(await tryit("link f1(root with dup)->f2", () => D.call("link_duplicate", { run_id: g, finding_id: f1.id, duplicate_of: f2.id, reason: "x" })))?.slice(0, 300));
    const gs = await D.call("gate_status", { run_id: g }); say(gs.gate, gs.reasons, gs.capped_non_blocking);
    await tryit("record without reviews", () => D.call("record_wave_gate", { run_id: run.run_id }));
  }
} catch (e) { say("ERR", e.stack.slice(0, 1500)); }
say(t); env.cleanup(); process.exit(0);
