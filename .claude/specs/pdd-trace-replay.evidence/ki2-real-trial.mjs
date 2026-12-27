// node real.mjs <tree> <into|out>: one real run of KI-2's steps; prints its log lines
import fs from "node:fs"; import path from "node:path";
const [, , tree, dir] = process.argv;
const T = path.join(tree, "plugins/spec-workflow/review-tracker");
const { setupTestEnv } = await import(T + "/test/helpers/env.mjs");
const H = await import(T + "/test/helpers/realign.mjs");
process.env.REVIEW_TRACKER_REX = "0";
const env = setupTestEnv("drv-ki2r-");
const { tools } = await import(T + "/server/review-tracker.mjs");
const D = H.drivers(tools);
const rules = H.execRules(["AC-1", "AC-2"]);
const model = { services: { web: { build: { context: "." } } } };
const dock = H.installFakeDocker(env.root, { model, exec: rules });
const ex = (n) => { const p = path.join(env.root, `ex${n}.sh`); H.write(p, `#!/bin/sh\nmkdir -p src\necho v > src/f${n}.txt\ngit add -A\ngit -c commit.gpgsign=false commit -qm f${n}\n`); fs.chmodSync(p, 0o755); return p; };
const claim = { scope_kind: "requirement", scope_ref: "AC-1", trigger: "GET /", consequence: "no body", evidence: "ran it" };
let run, g, repo; const log = [];
const wave = async (task, n) => {
  await D.call("route_wave", { run_id: run.run_id, candidates: [task] });
  const { lane } = await D.iterate(run, task, ex(n));
  await D.attest(run, lane.lane_id, task); await D.merge(run);
  return D.call("open_wave_gate", { run_id: run.run_id });
};
const receipt = async (id) => {
  const printed = `${id}: wrong`, argv = ["node", "probe.mjs", id];
  dock.setControl({ model, exec: [{ when: argv.join(" "), stdout: printed + "\n" }, ...rules] });
  const { deployment_id } = await D.call("start_deployment", { run_id: g });
  const r = await D.call("run_claim_check", { run_id: g, deployment_id, claim: id, verdict: "verified", service: "web", argv, expected: printed, observation: printed });
  await D.call("stop_deployment", { run_id: g, deployment_id }); return r.evidence_id;
};
const reviews = async (gate) => { for (const lane of gate.gate_lanes ?? []) {
  const p = path.join(env.root, `p-${gate.cycle}-${lane.lane}.md`); H.write(p, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
  const a = await D.call("assign_task", { run_id: g, lane: lane.lane, prompt_file: p });
  H.write(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\nVERDICT: SHIP\n`);
  await D.call("record_result", { run_id: g, lane: lane.lane, exit_code: 0 }); } };
const cls = (x) => (x.test_hardening ? "hardening" : "production");
const NF = 4, idx = (id) => Number(id.slice(2));
const state = async () => {
  const st = await D.call("get_run", { run_id: g });
  const impl = JSON.parse(fs.readFileSync(path.join(repo.dir ?? repo, ".spec-ralph/tracker.json"), "utf8"));
  const evs = st.findings.flatMap((f) => [{ s: f.seq, on: idx(f.id), kind: "original", cyc: f.cycle_added, cls: cls(f) }, ...f.independent_reports.filter((r) => !r.from_finding).map((r) => ({ s: r.seq, on: idx(f.id), kind: "re-report", cyc: r.cycle, cls: cls(r) }))]).sort((a, b) => a.s - b.s);
  const rank = new Map(evs.map((e, i) => [e.s, i + 1]));
  const findings = Array.from({ length: NF }, (_, i) => { const f = st.findings.find((x) => idx(x.id) === i + 1); const c = f?.capped_settled;
    return f ? { ex: true, cyc: f.cycle_added, cls: cls(f), into: f.merged_into ? idx(f.merged_into) : 0, st: { has: Boolean(c), c: c?.cycle ?? 0, keys: { $set: (c?.settled_report_keys ?? []).map((k) => rank.get(Number(k.split(":")[2]))) } } } : { ex: false, cyc: 0, cls: "hardening", into: 0, st: { has: false, c: 0, keys: { $set: [] } } }; });
  const gs = await D.call("gate_status", { run_id: g });
  return { findings, reports: { $set: evs.map(({ s, ...e }) => ({ seq: rank.get(s), ...e })) }, seq: evs.length, cycle: st.cycle, gated: Boolean(impl.waves.at(-1).gate), Gate: gs.unadjudicated_must_fix.length ? "HELD" : "OPEN" };
};
const step = async (action, inputs, f) => { let refused = false; try { await f(); } catch (e) { refused = e.message.slice(0, 120); } log.push({ action, inputs, state: await state(), ...(refused ? { refused: true, why: refused } : {}) }); };
const add = (k, extra = {}) => D.call("ledger_add", { run_id: g, severity: "MAJOR", description: `d ${log.length}`, lane: "codex", ...claim, ...(k === "hardening" ? { test_hardening: true } : {}), ...extra });
const link = (f, o) => async () => { const evidence = await receipt(`F-00${f}`); await D.call("link_duplicate", { run_id: g, finding_id: `F-00${f}`, duplicate_of: `F-00${o}`, evidence }); };
try {
  repo = H.makeRepo(env.root, "r", { stateDir: env.stateDir });
  run = await H.createNewRulesBuild(tools, env.root, { name: "b", repo, plan_opts: { steps: 2 }, params: { monotonic_gate: true } });
  let gate = await wave("T-1", 1); g = gate.gate_run_id;
  await step("Init", {}, async () => {});
  await step("NewFinding", { f: 1, k: "hardening" }, () => add("hardening"));
  await step("ReReport", { f: 1, k: "hardening" }, async () => add("hardening", { duplicate_of: "F-001", lane: "claude-blind", evidence: await receipt("F-001") }));
  await step("Link", { f: 1, g: 1 }, link(1, 1));
  await reviews(gate); await step("WaveGate", {}, () => D.call("record_wave_gate", { run_id: run.run_id }));
  await step("NextCycle", {}, async () => { gate = await wave("T-2", 2); });
  await step("NewFinding", { f: 2, k: "production" }, () => add("production"));
  await step("Link", dir === "into" ? { f: 2, g: 1 } : { f: 1, g: 2 }, dir === "into" ? link(2, 1) : link(1, 2));
  await step("Link", dir === "into" ? { f: 2, g: 1 } : { f: 1, g: 2 }, dir === "into" ? link(2, 1) : link(1, 2));
  await step("Link", dir === "into" ? { f: 1, g: 2 } : { f: 2, g: 1 }, dir === "into" ? link(1, 2) : link(2, 1));
  await step("NewFinding", { f: 3, k: "production" }, () => add("production"));
  await step("Link", dir === "into" ? { f: 1, g: 3 } : { f: 2, g: 3 }, dir === "into" ? link(1, 3) : link(2, 3));
  await reviews(gate); await step("WaveGate", {}, () => D.call("record_wave_gate", { run_id: run.run_id }));
} catch (e) { console.error("ERR", e.stack.slice(0, 1500)); }
env.cleanup(); fs.writeSync(1, "LOG" + JSON.stringify(log) + "\n"); process.exit(0);
