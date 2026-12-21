// The conformance report and the E4 record (model-conformance plan step 5, AC-5, pins P-5.1 to P-5.5): the committed
// conformance.json and Conformance.md, the verdict line on synthetic bases, `run.mjs --verify` against altered copies, and the
// timing replay. Expected values come from the plan, never from the report code under test.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FIXTURE_FILES, loadFixture } from "../../skills/spec-guard/scripts/conformance/traces.mjs";
import { buildMutant } from "../../skills/spec-guard/scripts/conformance/mutants.mjs";
import { basePart, endStateSha256, knownIssueFor, render, timingFields } from "../../skills/spec-guard/scripts/conformance/report.mjs";
import { gatesFor, runBase, runUnpaused } from "../../skills/spec-guard/scripts/conformance/run.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(TD, "../../../..");
const SCRIPTS = path.join(TD, "../../skills/spec-guard/scripts");
const RECORD = path.join(SCRIPTS, "guard-record.mjs");
const RUN = path.join(SCRIPTS, "conformance/run.mjs");
const REPORT_DIR = path.join(REPO, ".claude/specs/guard-integrity.conformance/KI-69");
const REPORT_JSON = path.join(REPORT_DIR, "conformance.json");
const REPORT_MD = path.join(REPORT_DIR, "Conformance.md");
const KI69 = path.join(REPO, ".claude/specs/guard-integrity.guards/KI-69");
const A2_DIGEST = "9512da72a716ba6d3c5e0e4eb199afaa7718312abe1ba438d8ebf55a697526be";
const A1_SHA = "c851a3b62f91271f6bff45c5d4ee0d90a24ad20a890ccc2563d167e6daab17be";
const IDS = ["M1", "M2", "M3", "M4", "M5", "M6"];
const JOBS = Math.max(2, Math.min(8, os.availableParallelism()));

const TOP_KEYS = [
  "schema_version", "guard", "recorder", "model_dir_digest", "fixture",
  "base", "defects", "mutants", "rate", "control", "result", "verdict", "timing",
];
const BASE_KEYS = ["traces_total", "traces_run", "trace_ids_sha256", "results", "crash_steps", "traces", "admitted_divergences", "coverage"];
const MEASURED_KEYS = [
  "status", "total_ms", "per_trace_mean_ms", "per_trace_max_ms", "unpaused_total_ms", "unpaused_per_trace_mean_ms",
  "unpaused_traces", "unpaused_crashes", "unpaused_trace_ids_sha256", "exits_match",
];

const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
const fileSha = (file) => sha(fs.readFileSync(file));
const idsSha = (ids) => sha(ids.join("\n"));
const a2Digest = (dir) => sha(JSON.stringify(fs.readdirSync(dir).sort().map((n) => [n, fileSha(path.join(dir, n))])));
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const { fixture: NORMAL, problems: normalProblems } = loadFixture(FIXTURE_FILES["Normal.cfg"]);
assert.deepEqual(normalProblems, [], "the committed Normal fixture loads");
const { fixture: BROKEN, problems: brokenProblems } = loadFixture(FIXTURE_FILES["Broken.cfg"]);
assert.deepEqual(brokenProblems, [], "the committed Broken fixture loads");

const committed = () => JSON.parse(fs.readFileSync(REPORT_JSON, "utf8"));
const isCrash = (i) => NORMAL.edges[i].action === "Crash";

test("P-5.1 the committed conformance.json has every listed key, bound to the recorder, the KI-69 dir and the fixtures, and Conformance.md is its render", () => {
  const report = committed();
  assert.deepEqual(Object.keys(report), TOP_KEYS);
  assert.equal(report.schema_version, 1);
  assert.equal(report.guard, "guard-integrity KI-69");
  assert.deepEqual(Object.keys(report.recorder), ["path", "sha256", "commit"]);
  assert.equal(report.recorder.sha256, fileSha(RECORD));
  assert.equal(report.recorder.commit, report.recorder.sha256 === A1_SHA ? "00993ea2fb8e83e7057215d2cb02a70df46e598e" : null);
  assert.equal(report.model_dir_digest, a2Digest(KI69));
  assert.equal(report.model_dir_digest, A2_DIGEST);
  assert.deepEqual(report.fixture, { normal_sha256: fileSha(FIXTURE_FILES["Normal.cfg"]), broken_sha256: fileSha(FIXTURE_FILES["Broken.cfg"]) });

  const normalIds = idsSha(NORMAL.traces.map((t) => t.id));
  const b = report.base;
  assert.deepEqual(Object.keys(b), BASE_KEYS);
  assert.equal(b.traces_total, NORMAL.traces.length);
  assert.equal(b.traces_run, NORMAL.traces.length);
  assert.equal(b.trace_ids_sha256, normalIds);
  assert.deepEqual(Object.keys(b.results), ["conforms", "admitted", "discrepancy", "truncated", "inconclusive"]);
  assert.equal(Object.values(b.results).reduce((x, y) => x + y, 0), b.traces_run);
  assert.deepEqual(Object.keys(b.admitted_divergences), ["AD-1", "AD-2", "AD-3"]);
  assert.deepEqual(Object.keys(b.coverage), ["replayed", "total", "by_action", "no_operation", "crash"]);
  assert.equal(b.coverage.total, 1332);
  assert.equal(b.traces.length, b.traces_run);
  b.traces.forEach((t, i) => {
    assert.equal(t.id, NORMAL.traces[i].id);
    assert.equal(t.steps, NORMAL.traces[i].edges.length);
    for (const k of ["id", "result", "steps_run", "steps", "exits", "end_state_sha256"]) assert.ok(Object.hasOwn(t, k), `${t.id} has ${k}`);
    for (const e of t.exits) assert.match(e, /^(crash@\d+|rc \d+ after \d+ ops)$/, `${t.id} exit ${e}`);
  });

  const ledgerCrashes = b.traces.reduce((n, t, i) => n + NORMAL.traces[i].edges.slice(0, t.steps_run).filter(isCrash).length, 0);
  assert.equal(b.crash_steps, ledgerCrashes);
  const complete = b.traces.every((t) => t.steps_run === t.steps);
  if (complete) assert.equal(b.crash_steps, NORMAL.traces.reduce((n, t) => n + t.edges.filter(isCrash).length, 0));

  assert.ok(Array.isArray(report.defects));
  for (const d of report.defects) assert.deepEqual(Object.keys(d), ["trace", "step", "action", "expected", "observed", "ki"]);

  assert.deepEqual(Object.keys(report.mutants), IDS);
  const dir = tmp("conformance-report-mutants-");
  try {
    for (const id of IDS) {
      const m = report.mutants[id];
      assert.deepEqual(Object.keys(m), ["recorder_sha256", "traces_run", "trace_ids_sha256", "detected", "first"]);
      assert.equal(m.traces_run, NORMAL.traces.length, `${id} traces_run`);
      assert.equal(m.trace_ids_sha256, normalIds, `${id} trace_ids_sha256`);
      assert.equal(m.recorder_sha256, buildMutant(id, path.join(dir, id)).sourceSha256, `${id} recorder_sha256`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(report.rate, `${IDS.filter((id) => report.mutants[id].detected).length}/6`);

  assert.deepEqual(Object.keys(report.control), ["traces_run", "trace_ids_sha256", "masquerade"]);
  assert.equal(report.control.traces_run, BROKEN.traces.length);
  assert.equal(report.control.trace_ids_sha256, idsSha(BROKEN.traces.map((t) => t.id)));

  const incomplete = b.traces.find((t) => t.steps_run < t.steps);
  if (incomplete) {
    assert.deepEqual(report.timing, { status: "unavailable", reason: `base not complete: ${incomplete.id}` });
  } else if (report.timing.status === "measured") {
    assert.deepEqual(Object.keys(report.timing), MEASURED_KEYS);
    assert.equal(report.timing.unpaused_traces, b.traces_run);
    assert.equal(report.timing.unpaused_crashes, b.crash_steps);
    assert.equal(report.timing.unpaused_trace_ids_sha256, b.trace_ids_sha256);
    assert.equal(report.timing.exits_match, true);
  } else {
    assert.equal(report.timing.status, "unavailable");
    const m = /^trace (\S+): exits or end state differ$/.exec(report.timing.reason);
    assert.ok(m && NORMAL.traces.some((t) => t.id === m[1]), `timing reason ${report.timing.reason}`);
  }

  assert.equal(fs.readFileSync(REPORT_MD, "utf8"), render(report));
  assert.equal(fs.readFileSync(REPORT_MD, "utf8").split("\n")[0], report.verdict);
});

const CONFORMING_STATE = { attempts: [], section: "none", status: "not guarded", lock: "none" };
const traceIdOf = (n) => `N-${String(n).padStart(3, "0")}`;

function syntheticRecords(count, edgeIndexes) {
  const per = Math.ceil(edgeIndexes.length / count);
  return Array.from({ length: count }, (_, i) => {
    const ledgerEdges = edgeIndexes.slice(i * per, (i + 1) * per);
    return {
      id: traceIdOf(i + 1),
      result: "conforms",
      truncated: false,
      steps: ledgerEdges.length,
      steps_run: ledgerEdges.length,
      ledger: ledgerEdges.map((edge) => ({ edge, kind: "conforms" })),
      step_records: ledgerEdges.map((edge, k) => ({ step: k + 1, edge, kind: "conforms", ops: [{ op: "renameSync", path: "demo.guards.md" }] })),
      discrepancies: [],
      admitted: [],
      exits: ["rc 0 after 7 ops"],
      end_state: CONFORMING_STATE,
    };
  });
}

const ALL_EDGES = NORMAL.edges.map((_, i) => i);

test("P-5.2 a synthetic conforming base covering all 1332 edges is conformance tested; one edge fewer is 1331/1332 transitions replayed", () => {
  assert.equal(ALL_EDGES.length, 1332);
  const full = basePart({ fixture: NORMAL, records: syntheticRecords(320, ALL_EDGES), recorderSha256: A1_SHA });
  assert.equal(full.base.coverage.replayed, 1332);
  assert.equal(full.result, "conforms");
  assert.equal(full.verdict, "conformance tested: 320 traces, 1332/1332 transitions, 0 discrepancies at c851a3b62f91");
  assert.equal(full.base.traces_run, 320, "traces_run counts the records, not the fixture's traces");
  assert.equal(full.base.traces_total, NORMAL.traces.length);
  assert.equal(full.base.trace_ids_sha256, idsSha(Array.from({ length: 320 }, (_, i) => traceIdOf(i + 1))));

  const missing = ALL_EDGES.filter((i) => i !== 17);
  const short = basePart({ fixture: NORMAL, records: syntheticRecords(320, missing), recorderSha256: A1_SHA });
  assert.equal(short.base.coverage.replayed, 1331);
  assert.equal(short.verdict, "conformance not established: 1331/1332 transitions replayed");
});

test("P-5.3 synthetic bases with one discrepancy and with one inconclusive trace are conformance not established with the cause", () => {
  const records = syntheticRecords(320, ALL_EDGES);
  const bad = records[4];
  bad.result = "discrepancy";
  const want = { attempts: [{ persisted: true, outcome: "pass" }], section: "pass", status: "not guarded", lock: "r1" };
  const seen = { ...want, section: "failed" };
  bad.discrepancies = [{ step: 7, action: "PublishSection", params: { r: "r1" }, expected: want, observed: seen, fields: ["section"] }];
  const withDiscrepancy = basePart({ fixture: NORMAL, records, recorderSha256: A1_SHA });
  assert.equal(withDiscrepancy.verdict, "conformance not established: 1 discrepancies (first N-005 step 7)");
  assert.deepEqual(withDiscrepancy.defects, [{ trace: "N-005", step: 7, action: "PublishSection(r1)", expected: want, observed: seen, ki: null }]);
  assert.equal(withDiscrepancy.base.results.discrepancy, 1);

  const kiText = [
    "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
    "|---|---|---|---|---|---|",
    "| KI-9 | conformance N-005 step 70 | conformance N-005 step 70 differs | x | y | open |",
    "| KI-10 | conformance N-005 step 7 | conformance N-005 step 7 differs | x | y | open |",
  ].join("\n");
  assert.equal(knownIssueFor(kiText, "N-005", 7), "KI-10", "step 7 never matches step 70");
  assert.equal(knownIssueFor(kiText, "N-005", 70), "KI-9");
  assert.equal(basePart({ fixture: NORMAL, records, recorderSha256: A1_SHA, knownIssues: kiText }).defects[0].ki, "KI-10");

  const records2 = syntheticRecords(320, ALL_EDGES);
  Object.assign(records2[1], { result: "inconclusive", reason: "no watched operation within 500 ms", steps_run: 0, ledger: [], step_records: [] });
  const withInconclusive = basePart({ fixture: NORMAL, records: records2, recorderSha256: A1_SHA });
  assert.equal(withInconclusive.verdict, "conformance not established: inconclusive N-002 (no watched operation within 500 ms)");
  assert.equal(withInconclusive.base.results.inconclusive, 1);
  assert.equal(withInconclusive.base.traces[1].reason, "no watched operation within 500 ms");
});

function verifyWith(part, mutate) {
  const dir = tmp("conformance-report-verify-");
  try {
    const copy = path.join(dir, "expected.json");
    const report = committed();
    mutate(report);
    fs.writeFileSync(copy, JSON.stringify(report, null, 2));
    const r = spawnSync(process.execPath, [RUN, "--verify", "--part", part, "--expected", copy, "--jobs", String(JOBS)], { encoding: "utf8", cwd: REPO });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const reportDirShas = () => Object.fromEntries(fs.readdirSync(REPORT_DIR).sort().map((n) => [n, fileSha(path.join(REPORT_DIR, n))]));

test("P-5.4 run.mjs --verify --expected names the first differing field of the part, ignores timing and leaves the committed file unchanged", () => {
  const before = reportDirShas();

  const m3 = verifyWith("M3", (r) => { r.mutants.M3.detected = !r.mutants.M3.detected; });
  assert.equal(m3.status, 1, m3.out);
  assert.match(m3.out, /^conformance verify M3: mutants\.M3\.detected differs \(expected (true|false), replay (true|false)\)$/m);

  const verdict = verifyWith("base", (r) => { r.verdict = `${r.verdict} (edited)`; });
  assert.equal(verdict.status, 1, verdict.out);
  assert.match(verdict.out, /^conformance verify base: verdict differs /m);

  const rate = verifyWith("control", (r) => { r.rate = r.rate === "0/6" ? "1/6" : "0/6"; });
  assert.equal(rate.status, 1, rate.out);
  assert.match(rate.out, /^conformance verify control: rate differs /m);

  const guard = verifyWith("M1", (r) => { r.guard = "guard-integrity KI-70"; });
  assert.equal(guard.status, 1, guard.out);
  assert.match(guard.out, /^conformance verify M1: guard differs /m);

  const extra = verifyWith("M2", (r) => { r.extra_field = 1; });
  assert.equal(extra.status, 1, extra.out);
  assert.match(extra.out, /^conformance verify M2: extra_field differs /m);

  const m7 = verifyWith("M4", (r) => { r.mutants.M7 = { ...r.mutants.M1 }; });
  assert.equal(m7.status, 1, m7.out);
  assert.match(m7.out, /^conformance verify M4: mutants\.M7 differs /m);

  const timingOnly = verifyWith("control", (r) => {
    if (r.timing.status === "measured") r.timing.total_ms += 1;
    else r.timing.total_ms = 1;
  });
  assert.equal(timingOnly.status, 0, timingOnly.out);
  assert.match(timingOnly.out, /^conformance verify control: ok$/m);

  assert.deepEqual(reportDirShas(), before, "the report dir is unchanged");
});

const shiftCrash = (_trace, gates) => Object.fromEntries(Object.entries(gates).map(([r, g]) => {
  const m = /^crash:(\d+)$/.exec(g);
  return [r, m ? `crash:${Number(m[1]) + 1}` : g];
}));

test("P-5.5 the timing replay of the first trace with a Crash and a Reclaim is measured; a crash ordinal shifted by one is unavailable", async () => {
  const trace = NORMAL.traces.find((t) => t.edges.some(isCrash) && t.edges.some((i) => NORMAL.edges[i].action === "Reclaim"));
  assert.ok(trace, "a Normal trace has a Crash and a Reclaim");
  const stepped = await runBase({ fixture: NORMAL, traces: [trace], jobs: 1 });
  const [record] = stepped.records;
  assert.equal(record.steps_run, record.steps);
  const crashExit = record.exits.find((e) => e.startsWith("crash@"));
  assert.ok(crashExit, `the stepped run crashed a recorder: ${record.exits}`);

  const unpaused = await runUnpaused({ fixture: NORMAL, records: stepped.records, jobs: 1 });
  assert.deepEqual(unpaused.records[0].exits, record.exits, "the same exits, the crash at the same watched-operation ordinal");
  assert.equal(endStateSha256(unpaused.records[0]), endStateSha256(record));
  const timing = timingFields({ stepped, unpaused });
  assert.equal(timing.status, "measured");
  assert.equal(timing.unpaused_traces, 1);
  assert.equal(timing.unpaused_crashes, record.exits.filter((e) => e.startsWith("crash@")).length);
  assert.equal(timing.exits_match, true);

  assert.ok(Object.values(gatesFor(trace, NORMAL, record)).includes(`crash:${crashExit.slice("crash@".length)}`));
  const shifted = await runUnpaused({ fixture: NORMAL, records: stepped.records, jobs: 1, gates: shiftCrash });
  assert.deepEqual(timingFields({ stepped, unpaused: shifted }), { status: "unavailable", reason: `trace ${trace.id}: exits or end state differ` });

  const incomplete = { ...stepped, records: [{ ...record, steps_run: record.steps - 1 }] };
  assert.deepEqual(timingFields({ stepped: incomplete, unpaused }), { status: "unavailable", reason: `base not complete: ${trace.id}` });
});

test("a recorder the harness killed before its watched operation k is reported as crash@k", () => {
  const record = {
    id: "N-001", result: "discrepancy", truncated: true, steps: 2, steps_run: 1,
    ledger: [{ edge: 0, kind: "conforms" }], exits: ["teardown@3", "rc 0 after 2 ops"], end_state: CONFORMING_STATE,
    discrepancies: [{ step: 2, action: "TakeLock", params: { r: "r2" }, expected: "a", observed: "b", fields: ["lock"] }],
  };
  const { base } = basePart({ fixture: NORMAL, records: [record], recorderSha256: A1_SHA });
  assert.deepEqual(base.traces[0].exits, ["crash@3", "rc 0 after 2 ops"]);
});
