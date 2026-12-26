import { test, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { assertLinesAreCalls, createConnectedRepo, replayGuard } from "./helpers/replay-connected.mjs";
import { setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-replay-ki2-");
after(env.cleanup);

const { judge } = await import(path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/replay-trace.mjs"));

const ID = "KI-2";
const CONTROL_RUNS = 20;
const thisTree = createConnectedRepo(path.join(env.root, "this-tree"));
const replayed = await replayGuard(thisTree, ID, { record: true });
const [onThisCode, unedited, withoutGuard] = replayed.recordings;

const GATE_STATE = "gate/review-run/tracker.json";
const FINDINGS_OF_THE_MODEL = 4;
const NOT_RECORDED = { ex: false, cyc: 0, cls: "hardening", into: 0, st: { has: false, c: 0, keys: { $set: [] } } };
const NO_STEP = ["preflight_impl_run", "create_impl_run", "start_deployment", "run_claim_check", "gate_status"];
const WAVE = ["assign_lane_iteration", "record_lane_iteration", "assign_lane_attest", "record_lane_attest", "assign_wave_merge", "record_wave_merge", "open_wave_gate"];

const kindOf = (report) => (report.test_hardening === true ? "hardening" : "production");
const numberOf = (findings, id) => {
  const at = findings.findIndex((finding) => finding.id === id);
  return at < 0 ? Number(id.replace("F-", "")) : at + 1;
};

/** Every report of the gate run in the order of the tracker's events, with the key a settlement names it by. */
function readReports(findings) {
  const all = [];
  for (const finding of findings) {
    all.push({ on: finding, kind: "original", cycle: finding.cycle_added, by: finding });
    for (const one of finding.independent_reports) if (one.from_finding === undefined) all.push({ on: finding, kind: "re-report", cycle: one.cycle, by: one });
  }
  all.sort((a, b) => a.by.seq - b.by.seq);
  return all.map(({ on, kind, cycle, by }, n) => ({
    key: `${cycle}:${by.lane}:${by.seq}:${by.severity}`,
    value: { seq: n + 1, on: numberOf(findings, on.id), kind, cyc: cycle, cls: kindOf(by) },
  }));
}

function readState({ buildFile, gateFile }, contentOf) {
  const { cycle, findings } = JSON.parse(contentOf(gateFile));
  const wave = JSON.parse(contentOf(buildFile)).waves.find(({ gate_cycle }) => gate_cycle === cycle);
  const reports = readReports(findings);
  const settlement = (settled) => {
    if (settled === undefined) return NOT_RECORDED.st;
    const named = reports.filter(({ key }) => settled.settled_report_keys.includes(key));
    assert.equal(named.length, settled.settled_report_keys.length, "each key of a settlement names one report");
    return { has: true, c: settled.cycle, keys: { $set: named.map(({ value }) => value.seq) } };
  };
  const recorded = findings.map((finding) => ({
    ex: true,
    cyc: finding.cycle_added,
    cls: kindOf(finding),
    into: finding.merged_into === null ? 0 : numberOf(findings, finding.merged_into),
    st: settlement(finding.capped_settled),
  }));
  return {
    findings: [...recorded, ...Array(FINDINGS_OF_THE_MODEL - recorded.length).fill(NOT_RECORDED)],
    reports: { $set: reports.map(({ value }) => value) },
    seq: reports.length,
    cycle,
    gated: wave.gate !== undefined && wave.gate !== null,
  };
}

function filesOf(calls) {
  const { answer } = calls.find(({ tool }) => tool === "create_impl_run");
  return { buildFile: answer.state_file, gateFile: path.join(answer.output_dir, GATE_STATE) };
}

function readStep({ tool, args, before }, files) {
  const earlier = () => JSON.parse(before(files.gateFile)).findings;
  if (tool === "record_wave_gate") return { action: "WaveGate", inputs: {} };
  if (tool === "link_duplicate") return { action: "Link", inputs: { f: numberOf(earlier(), args.finding_id), g: numberOf(earlier(), args.duplicate_of) } };
  assert.equal(tool, "ledger_add", `${tool} is no step of the model`);
  assert.equal(args.severity, "MAJOR");
  if (args.duplicate_of !== undefined) return { action: "ReReport", inputs: { f: numberOf(earlier(), args.duplicate_of), k: kindOf(args) } };
  return { action: "NewFinding", inputs: { f: earlier().length + 1, k: kindOf(args) } };
}

function readSteps(calls) {
  const files = filesOf(calls);
  const steps = [];
  for (const [n, call] of calls.entries()) {
    const { tool, error } = call;
    if (error) assert.equal(error.name, "ToolError", error.message);
    if (NO_STEP.includes(tool) || (tool === "route_wave" && !error)) continue;
    if (WAVE.includes(tool)) assert.equal(error, undefined, `${tool}: ${error?.message}`);
    if (WAVE.includes(tool) && tool !== "open_wave_gate") continue;
    const next = calls.slice(n + 1).find((later) => later.tool !== "start_deployment");
    assert.equal(next?.tool, "gate_status", `gate_status follows ${tool}`);
    const opensGate = tool === "route_wave" || tool === "open_wave_gate";
    const step = opensGate ? { action: steps.length === 0 ? "Init" : "NextCycle", inputs: {} } : readStep(call, files);
    const state = { ...readState(files, call.after), Gate: next.answer.unadjudicated_must_fix.length > 0 ? "HELD" : "OPEN" };
    steps.push({ ...step, state, refused: error !== undefined });
  }
  return steps;
}

const DIRECTIONS = ["new into settled", "settled into new"];
const requests = (lines) => lines.map(({ action, inputs }) => ({ action, inputs }));
const linksInSecondCycle = (lines) => lines.flatMap((line, n) => {
  if (line.action !== "Link" || line.refused || line.state.cycle !== 2) return [];
  const { findings } = lines[n - 1].state;
  const from = findings[line.inputs.f - 1];
  const into = findings[line.inputs.g - 1];
  const isLaterProduction = (one, settled) => one.cls === "production" && settled.st.has && one.cyc > settled.st.c;
  if (isLaterProduction(from, into)) return [{ line: n + 1, direction: "new into settled" }];
  if (isLaterProduction(into, from)) return [{ line: n + 1, direction: "settled into new" }];
  return [];
});

test("P-8.3 the replay of KI-2 on this tree agrees, with refused links and links in both directions in the second cycle", () => {
  assert.deepEqual([replayed.exit, replayed.lastLine], [0, "agrees"], replayed.stderr);
  const { verdict, facts } = replayed.result;
  assert.equal(verdict, "agrees");
  assert.ok(facts.runs >= 105, `${facts.runs} runs`);
  assert.ok(facts.actions.Link.refused > 0);
  const links = onThisCode.runs.flatMap(linksInSecondCycle);
  for (const direction of DIRECTIONS) assert.ok(links.some((link) => link.direction === direction), direction);
});

test("P-8.3 without the guard a link of either direction is rejected at its line, where the gate is OPEN and with the guard HELD", () => {
  assert.equal(replayed.recordings.length, 3, replayed.lastLine);
  assert.deepEqual([unedited.runs.length, withoutGuard.runs.length], [CONTROL_RUNS, CONTROL_RUNS]);
  const { runs: verdicts, reason } = judge(thisTree.modelDir(ID), withoutGuard.runs, replayed.view);
  assert.equal(reason, undefined);
  const rejected = withoutGuard.runs.flatMap((lines, n) => linksInSecondCycle(lines)
    .filter(({ line }) => !verdicts[n].accepted && verdicts[n].line === line)
    .map((link) => ({ ...link, n })));
  for (const direction of DIRECTIONS) {
    const found = rejected.filter((link) => link.direction === direction);
    assert.ok(found.length > 0, `no run is rejected at a link of ${direction}`);
    for (const { n, line } of found) {
      const [edited, guarded] = [withoutGuard, unedited].map(({ runs }) => runs[n].slice(0, line));
      assert.deepEqual(requests(edited), requests(guarded));
      assert.deepEqual([edited.at(-1).state.Gate, guarded.at(-1).state.Gate], ["OPEN", "HELD"], `run ${n + 1}`);
    }
  }
});

test("P-8.3 without Gate in the view the model accepts every run of the code without the guard", () => {
  assert.equal(replayed.recordings.length, 3, replayed.lastLine);
  const { runs: verdicts, reason } = judge(thisTree.modelDir(ID), withoutGuard.runs, replayed.view.filter((name) => name !== "Gate"));
  assert.equal(reason, undefined);
  assert.equal(verdicts.length, CONTROL_RUNS);
  assert.deepEqual(verdicts.filter(({ accepted }) => !accepted), []);
});

test("P-8.3 the tracker refuses a link of a finding to itself, of one that is linked, and of one that has duplicates", () => {
  const messages = onThisCode.runs.flatMap((_, n) => onThisCode.callsOfRun(n + 1))
    .filter(({ tool, error }) => tool === "link_duplicate" && error).map(({ error }) => error.message);
  for (const reason of [/cannot be merged into itself/, /is already merged into/, /already has duplicates merged into it/]) {
    assert.ok(messages.some((message) => reason.test(message)), String(reason));
  }
});

test("P-8.3 the runs link, re-report and record the gate again after a wave's gate, and re-report a merged finding", () => {
  const steps = onThisCode.runs.flatMap((lines) => lines.slice(1).map((line, n) => ({ ...line, before: lines[n].state }))).filter(({ refused }) => !refused);
  const afterGate = steps.filter(({ before }) => before.gated);
  for (const action of ["Link", "ReReport", "WaveGate"]) assert.ok(afterGate.some((step) => step.action === action), action);
  const onMerged = steps.filter(({ action, inputs, before }) => action === "ReReport" && before.findings[inputs.f - 1].into !== 0);
  assert.ok(onMerged.length > 0, "no re-report names a merged finding");
  for (const { inputs, before, state } of onMerged) {
    const newest = state.reports.$set.find(({ seq }) => seq === state.seq);
    assert.equal(newest.on, before.findings[inputs.f - 1].into);
  }
});

test("P-8.5 every line the driver logs is a call of the tracker with that outcome and those values", () => {
  assert.equal(replayed.recordings.length, 3, replayed.lastLine);
  assert.ok(onThisCode.runs.length >= 105, replayed.lastLine);
  for (const recording of replayed.recordings) assertLinesAreCalls(recording, readSteps);
});

test("P-8.5 every link and re-report cites a verified receipt for the finding it is about", () => {
  for (const n of onThisCode.runs.keys()) {
    const calls = onThisCode.callsOfRun(n + 1);
    const { gateFile } = filesOf(calls);
    const receipts = new Map(calls.filter(({ tool }) => tool === "run_claim_check").map(({ args, answer }) => [answer.evidence_id, args]));
    for (const { tool, args, before } of calls) {
      if (tool !== "link_duplicate" && args.duplicate_of === undefined) continue;
      const { findings } = JSON.parse(before(gateFile));
      const reported = findings.find(({ id }) => id === args.duplicate_of);
      const about = tool === "link_duplicate" ? args.finding_id : reported?.merged_into ?? args.duplicate_of;
      const { claim, verdict } = receipts.get(args.evidence);
      assert.deepEqual({ claim, verdict }, { claim: about, verdict: "verified" }, `run ${n + 1}`);
    }
  }
});
