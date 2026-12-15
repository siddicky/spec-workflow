import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defectViews, defectOf, gateHolds, reviewIssues, discretionaryFindings } from "../server/gate-model.mjs";
import { localBodyCallSites } from "./monotonic-pins.mjs";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(TEST_DIR, "monotonic-pins.mjs");
const GATE_MODEL = path.join(TEST_DIR, "..", "server", "gate-model.mjs");

const BASE_VIEW_KEYS = [
  "id", "root", "members", "reports", "severity", "severity_reported", "must_fix", "reported_must_fix", "scope",
  "scope_recorded", "disposition", "dismissed", "reported_again", "carried", "authors", "fix", "rereported",
  "fix_landed", "fix_attestation", "resolved", "accepted_by_operator", "late", "needs_confirmation", "confirmed_by",
  "new_in", "surfaced_in",
];
const BASE_REPORT_KEYS = ["on", "kind", "lane", "severity", "scope", "cycle", "seq", "blind", "answer", "live", "carried", "outside"];
const BASE_HOLD_KEYS = [
  "cycle", "gated", "confirmation", "unreconciled", "defects", "must_fix", "unadjudicated", "adopted", "not_fixed",
  "not_attested", "fix_rejected", "stale_critical", "stale_major", "fresh", "late", "holding", "uncovered",
  "not_blind_reviewed", "open",
];
const MONOTONIC_VIEW_KEYS = ["severity_uncapped", "test_hardening_only", "fix_lock_capped", "capped_settled", "capped_reason"];
const MONOTONIC_HOLD_KEYS = ["fix_lock_cycle", "capped_non_blocking"];

function ledger({ cycle = 1, monotonic = true, locked = [], ...rest } = {}) {
  const state = {
    cycle,
    findings: [],
    lanes: {},
    event_seq: 0,
    convergence_check: false,
    ...(monotonic ? { monotonic_gate: true } : {}),
    ...(locked.length ? { fix_lock_cycles: Object.fromEntries(locked.map((c) => [String(c), { at: "t" }])) } : {}),
    ...rest,
  };
  const seq = () => ++state.event_seq;
  return {
    state,
    add(id, fields = {}) {
      const f = {
        id, cycle_added: 1, scope: null, lane: "L1", severity: "MAJOR", disposition: null, disposition_note: null,
        attestations: [], independent_reports: [], merged_into: null, fix_log: [], adjudication_history: [],
        carried_from: null, reopens: [], ...fields, seq: seq(),
      };
      state.findings.push(f);
      return f;
    },
    report(f, fields) {
      f.independent_reports.push({ lane: "L2", cycle: state.cycle, blind: true, scope: null, ...fields, seq: seq() });
    },
    merge(into, from) {
      from.merged_into = into.id;
      from.merged_seq = seq();
    },
    adopt(f) {
      f.disposition = "ADOPTED";
      f.adjudicated_seq = seq();
      f.fix_log.push({ seq: seq(), cycle: null });
    },
  };
}

const view = (state, id) => defectOf(state, id);
const planKey = (cycle, lane, seq, severity) => `${cycle}:${lane}:${seq}:${severity}`;

test("P-1.1 unflagged defectViews, reports and gateHolds keep the exact baseline keys", () => {
  for (const monotonic of [false, true]) {
    const l = ledger({ cycle: 2, monotonic, locked: [2] });
    const a = l.add("F-001", { cycle_added: 2, coverage: true, test_hardening: true });
    l.add("F-002", { severity: "MINOR", test_hardening: true, capped_settled: { cycle: 1, reason: "fix_lock", settled_report_keys: [] } });
    l.report(a, { severity: "MAJOR", test_hardening: true, gate_defect: false, claim: { scope_kind: "requirement" } });
    const views = defectViews(l.state);
    const holds = gateHolds(l.state);
    const viewKeys = monotonic ? [...BASE_VIEW_KEYS, ...MONOTONIC_VIEW_KEYS] : BASE_VIEW_KEYS;
    const reportKeys = monotonic ? [...BASE_REPORT_KEYS.slice(0, 8), "gate_defect", "coverage", "test_hardening", "scope_kind", ...BASE_REPORT_KEYS.slice(8)] : BASE_REPORT_KEYS;
    for (const v of views) {
      assert.deepEqual(Object.keys(v), viewKeys);
      for (const r of v.reports) assert.deepEqual(Object.keys(r), reportKeys);
    }
    assert.deepEqual(Object.keys(holds), monotonic ? [...BASE_HOLD_KEYS.slice(0, -1), ...MONOTONIC_HOLD_KEYS, "open"] : BASE_HOLD_KEYS);
  }
});

test("P-1.1 unflagged states never cap: a test_hardening or locked coverage MAJOR stays must-fix", () => {
  const l = ledger({ cycle: 2, monotonic: false, locked: [2] });
  l.add("F-001", { cycle_added: 2, test_hardening: true });
  l.add("F-002", { cycle_added: 2, coverage: true });
  for (const v of defectViews(l.state)) {
    assert.equal(v.severity, "MAJOR");
    assert.equal(v.must_fix, true);
  }
  assert.equal(gateHolds(l.state).open, false);
});

test("P-1.1 reviewIssues checks v0 receipts only when monotonic_gate is on", () => {
  for (const monotonic of [false, true]) {
    const l = ledger({ monotonic });
    l.state.lanes = { L1: { role: "verify", results: [{ cycle: 1, task: { attempt_id: "a1" }, review_reconciliation: { error: "malformed review" } }] } };
    assert.deepEqual(reviewIssues(l.state), monotonic ? [{ lane: "L1", attempt_id: "a1", reason: "malformed review" }] : []);
  }
});

function writeFixtures() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "monotonic-pins-"));
  const put = (name, body) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `import test from "node:test";\n${body}\n`);
    return file;
  };
  return {
    dir,
    good: put("good.test.mjs", 'test("P-1.1 a", () => {});\ntest("P-1.2 b", () => {});'),
    goodToo: put("good-too.test.mjs", 'test("P-1.1 c", () => {});'),
    zero: put("zero.test.mjs", 'test("unrelated", () => {});'),
    skipped: put("skipped.test.mjs", 'test("P-1.1 s", { skip: true }, () => {});\ntest("P-1.2 t", { todo: true }, () => {});'),
    failing: put("failing.test.mjs", 'test("P-1.1 f", () => { throw new Error("boom"); });\ntest("P-1.2 g", () => {});'),
    missing: path.join(dir, "missing.test.mjs"),
    testless: put("testless.test.mjs", "export const x = 1;"),
  };
}

function copyRunner(dir) {
  const testDir = path.join(dir, "test");
  fs.mkdirSync(path.join(dir, "server"), { recursive: true });
  fs.mkdirSync(testDir);
  fs.symlinkSync(path.join(TEST_DIR, "../server/node_modules"), path.join(dir, "server/node_modules"));
  const script = path.join(testDir, "monotonic-pins.mjs");
  fs.copyFileSync(RUNNER, script);
  return { script, testDir };
}

function runner(args, script = RUNNER) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env });
}

test("P-1.2 monotonic-pins exits 1 on a missing, zero-match, testless, all-skipped or failing file", () => {
  const fx = writeFixtures();
  try {
    const control = runner(["P-1", fx.good, fx.goodToo]);
    assert.equal(control.status, 0, control.stderr);
    for (const [bad, args] of [
      [fx.missing, ["P-1", fx.good, fx.missing]],
      [fx.zero, ["P-1", fx.good, fx.zero]],
      [GATE_MODEL, ["P-1", fx.good, GATE_MODEL]],
      [fx.skipped, ["P-1", fx.good, fx.skipped]],
      [fx.failing, ["P-1", fx.good, fx.failing]],
      [GATE_MODEL, ["--verify-files", fx.goodToo, GATE_MODEL]],
      [fx.skipped, ["--verify-files", fx.goodToo, fx.skipped]],
      [fx.missing, ["--verify-files", fx.goodToo, fx.missing]],
      [fx.testless, ["--verify-files", fx.goodToo, fx.testless]],
    ]) {
      const r = runner(args);
      assert.equal(r.status, 1, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      assert.ok(r.stderr.includes(bad), `stderr names ${bad}: ${r.stderr}`);
    }
    assert.equal(runner(["--verify-files", fx.goodToo, fx.zero]).status, 0);
    const uncovered = runner(["P-1", fx.goodToo]);
    assert.equal(uncovered.status, 1);
    assert.match(uncovered.stderr, /no passing test for P-1\.2/);
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("P-1.2 monotonic-pins --verify-family exits 1 when an expected sibling is deleted", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "monotonic-family-"));
  try {
    const { script, testDir } = copyRunner(dir);
    for (const name of ["adaptive-empty-wave.test.mjs", "discretionary-budget.test.mjs", "release.test.mjs"])
      fs.writeFileSync(path.join(testDir, name), 'import test from "node:test";\ntest("passes", () => {});\n');
    const whole = runner(["--verify-family", "core"], script);
    assert.equal(whole.status, 0, whole.stderr);
    fs.rmSync(path.join(testDir, "discretionary-budget.test.mjs"));
    const deleted = runner(["--verify-family", "core"], script);
    assert.equal(deleted.status, 1);
    assert.match(deleted.stderr, /missing file: .*discretionary-budget\.test\.mjs/);
    const buildLoop = runner(["--verify-family", "build-loop"], script);
    assert.equal(buildLoop.status, 1);
    assert.match(buildLoop.stderr, /missing file: .*build-loop-accept\.test\.mjs/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P-2.2 a pure test_hardening defect caps MAJOR to MINOR, keeps MINOR and NOTE, never caps CRITICAL", () => {
  for (const [severity, expected, mustFix] of [["MAJOR", "MINOR", false], ["MINOR", "MINOR", false], ["NOTE", "NOTE", false], ["CRITICAL", "CRITICAL", true]]) {
    const l = ledger({ cycle: 2 });
    l.add("F-001", { severity, test_hardening: true, cycle_added: 2 });
    const v = view(l.state, "F-001");
    assert.equal(v.severity, expected, severity);
    assert.equal(v.must_fix, mustFix, severity);
    assert.equal(v.capped_reason, severity === "CRITICAL" ? null : "test_hardening", severity);
    const holds = gateHolds(l.state);
    assert.equal(holds.open, !mustFix, severity);
    assert.deepEqual(holds.capped_non_blocking.map((d) => d.id), severity === "CRITICAL" ? [] : ["F-001"]);
  }
});

test("P-2.2 a capped test_hardening defect never holds the gate, unadjudicated or ADOPTED", () => {
  const l = ledger({ cycle: 1 });
  const f = l.add("F-001", { test_hardening: true });
  l.report(f, { severity: "MAJOR", test_hardening: true });
  assert.equal(gateHolds(l.state).open, true);
  l.adopt(f);
  assert.equal(view(l.state, "F-001").disposition, "ADOPTED");
  assert.equal(gateHolds(l.state).open, true);
});

test("P-2.2 non-carried pure test_hardening stays non-blocking as the run moves to later cycles", () => {
  for (const cycle of [1, 2, 3]) {
    const l = ledger({ cycle, locked: cycle === 2 ? [2] : [] });
    l.add("F-001", { cycle_added: 1, test_hardening: true });
    const v = view(l.state, "F-001");
    assert.equal(v.must_fix, false, `cycle ${cycle}`);
    assert.equal(v.capped_reason, "test_hardening", `cycle ${cycle}`);
  }
});

test("P-3.2 merging test_hardening or coverage into a blocking defect stays must-fix in every order", () => {
  for (const kind of ["test_hardening", "coverage"]) {
    for (const order of ["blocker-root", "note-root", "re-report"]) {
      for (const blockerSev of ["MAJOR", "CRITICAL"]) {
        const l = ledger({ cycle: 2, locked: [2] });
        const blocker = l.add("F-001", { cycle_added: 2, severity: blockerSev });
        if (order === "re-report") l.report(blocker, { severity: "MINOR", [kind]: true });
        else {
          const note = l.add("F-002", { cycle_added: 2, severity: "MINOR", [kind]: true });
          if (order === "blocker-root") l.merge(blocker, note);
          else l.merge(note, blocker);
        }
        const [d] = defectViews(l.state);
        assert.equal(d.must_fix, true, `${kind} ${order} ${blockerSev}`);
        assert.equal(d.severity, blockerSev);
        assert.equal(d.capped_reason, null);
        assert.equal(gateHolds(l.state).open, false);
      }
    }
  }
});

test("P-3.2 gate_defect on any member blocks the cap whichever way it is merged", () => {
  for (const order of ["gate-root", "th-root", "re-report"]) {
    const l = ledger({ cycle: 2 });
    const th = l.add("F-001", { cycle_added: 2, test_hardening: true });
    if (order === "re-report") l.report(th, { severity: "MAJOR", gate_defect: true });
    else {
      const gd = l.add("F-002", { cycle_added: 2, severity: "MINOR", gate_defect: true, test_hardening: true });
      if (order === "gate-root") l.merge(gd, th);
      else l.merge(th, gd);
    }
    const [d] = defectViews(l.state);
    assert.equal(d.must_fix, true, order);
    assert.equal(d.capped_reason, null, order);
  }
});

test("P-3.2 a standalone test_hardening defect caps cleanly beside an unrelated blocker", () => {
  const l = ledger({ cycle: 1 });
  l.add("F-001", { test_hardening: true });
  l.add("F-002", { severity: "MAJOR" });
  assert.equal(view(l.state, "F-001").must_fix, false);
  assert.equal(view(l.state, "F-002").must_fix, true);
});

test("P-3.3 a stakes report blocks fix_lock and test_hardening caps in both merge directions", () => {
  for (const order of ["stakes-root", "coverage-root", "independent"]) {
    const l = ledger({ cycle: 2, locked: [2] });
    const cov = l.add("F-001", { cycle_added: 2, coverage: true });
    if (order === "independent") l.report(cov, { severity: "MINOR", coverage: true, claim: { scope_kind: "stakes" } });
    else {
      const stakes = l.add("F-002", { cycle_added: 2, severity: "MINOR", coverage: true, claim: { scope_kind: "stakes" } });
      if (order === "stakes-root") l.merge(stakes, cov);
      else l.merge(cov, stakes);
    }
    const [d] = defectViews(l.state);
    assert.equal(d.must_fix, true, order);
    assert.equal(d.severity, "MAJOR", order);
    assert.equal(d.capped_reason, null, order);
  }
  const l = ledger({ cycle: 1 });
  l.add("F-001", { test_hardening: true, scope_kind: "stakes" });
  assert.equal(view(l.state, "F-001").must_fix, true);
});

test("P-3.3 an independent MINOR stakes re-report keeps a locked coverage MAJOR uncapped and held, v0 top-level and v1 claim", () => {
  const stakesShapes = {
    "v0 top-level scope_kind": { review_contract_version: 0, report: { scope_kind: "stakes" } },
    "v1 nested claim scope_kind": { review_contract_version: 1, report: { claim: { scope_kind: "stakes" } } },
  };
  for (const [shape, { review_contract_version, report }] of Object.entries(stakesShapes)) {
    const l = ledger({ cycle: 2, locked: [2], review_contract_version });
    const cov = l.add("F-001", { cycle_added: 2, coverage: true });
    l.report(cov, { severity: "MINOR", coverage: true, ...report });
    const [d] = defectViews(l.state);
    assert.equal(d.must_fix, true, shape);
    assert.equal(d.severity, "MAJOR", shape);
    assert.equal(d.capped_reason, null, shape);
    assert.equal(d.fix_lock_capped, false, shape);
    const holds = gateHolds(l.state);
    assert.equal(holds.open, false, shape);
    assert.deepEqual(holds.capped_non_blocking, [], shape);
  }
});

test("P-5.3 a locked cycle caps new coverage, test_hardening and outside_diff MAJORs as fix_lock", () => {
  const l = ledger({ cycle: 2, locked: [2] });
  l.add("F-001", { cycle_added: 2, coverage: true });
  l.add("F-002", { cycle_added: 2, scope: "outside_diff" });
  l.add("F-003", { cycle_added: 2, test_hardening: true });
  for (const id of ["F-001", "F-002", "F-003"]) {
    const v = view(l.state, id);
    assert.equal(v.capped_reason, "fix_lock", id);
    assert.equal(v.fix_lock_capped, true, id);
    assert.equal(v.severity, "MINOR", id);
    assert.equal(v.must_fix, false, id);
  }
  assert.equal(view(l.state, "F-003").test_hardening_only, true);
  const holds = gateHolds(l.state);
  assert.equal(holds.fix_lock_cycle, true);
  assert.equal(holds.open, true);
});

test("P-5.3 a locked cycle keeps IN-DIFF regressions, CRITICAL, earlier-cycle and carried findings blocking", () => {
  const l = ledger({ cycle: 2, locked: [2] });
  l.add("F-001", { cycle_added: 2, scope: "in_diff" });
  l.add("F-002", { cycle_added: 2, severity: "CRITICAL", coverage: true });
  l.add("F-003", { cycle_added: 1, coverage: true });
  l.add("F-004", { cycle_added: 0, coverage: true, carried_from: "R-old" });
  l.add("F-005", { cycle_added: 0, test_hardening: true, carried_from: "R-old" });
  for (const id of ["F-001", "F-002", "F-003", "F-004", "F-005"]) {
    const v = view(l.state, id);
    assert.equal(v.must_fix, true, id);
    assert.equal(v.capped_reason, null, id);
  }
  assert.equal(gateHolds(l.state).open, false);
});

test("P-5.3 a carried test_hardening MAJOR stays blocking in a full cycle too", () => {
  const l = ledger({ cycle: 3 });
  l.add("F-001", { cycle_added: 0, test_hardening: true, carried_from: "R-old" });
  assert.equal(view(l.state, "F-001").must_fix, true);
  assert.equal(gateHolds(l.state).open, false);
});

test("P-5.3 an unsettled locked cycle-2 coverage or outside_diff MAJOR blocks again in full cycle 3", () => {
  const l = ledger({ cycle: 2, locked: [2] });
  l.add("F-001", { cycle_added: 2, coverage: true });
  l.add("F-002", { cycle_added: 2, scope: "outside_diff" });
  assert.equal(gateHolds(l.state).open, true);
  l.state.cycle = 3;
  for (const id of ["F-001", "F-002"]) {
    const v = view(l.state, id);
    assert.equal(v.must_fix, true, id);
    assert.equal(v.severity, "MAJOR", id);
    assert.equal(v.capped_reason, null, id);
  }
  assert.equal(gateHolds(l.state).fix_lock_cycle, false);
  assert.equal(gateHolds(l.state).open, false);
});

function settledLedger() {
  const l = ledger({ cycle: 2, locked: [2] });
  const f = l.add("F-002", { cycle_added: 2, lane: "L1", coverage: true });
  f.capped_settled = { cycle: 2, reason: "fix_lock", settled_report_keys: [planKey(2, "L1", f.seq, "MAJOR")] };
  l.state.cycle = 3;
  delete l.state.fix_lock_cycles;
  return { l, f };
}

test("P-6.1 a settled fix_lock cap survives reload into a later full gate", () => {
  const { l } = settledLedger();
  const reloaded = JSON.parse(JSON.stringify(l.state));
  const v = view(reloaded, "F-002");
  assert.equal(v.must_fix, false);
  assert.equal(v.capped_reason, "fix_lock");
  assert.equal(v.fix_lock_capped, false);
  assert.deepEqual(v.capped_settled, reloaded.findings[0].capped_settled);
  assert.equal(gateHolds(reloaded).open, true);
});

test("P-6.1 a later MINOR, NOTE or test_hardening re-report keeps the settled cap", () => {
  for (const extra of [{ severity: "MINOR" }, { severity: "NOTE" }, { severity: "MAJOR", test_hardening: true }]) {
    const { l, f } = settledLedger();
    l.report(f, { lane: "L3", cycle: 3, ...extra });
    const v = view(l.state, "F-002");
    assert.equal(v.must_fix, false, JSON.stringify(extra));
    assert.equal(v.capped_reason, "fix_lock", JSON.stringify(extra));
  }
});

test("P-6.1 a later blocking production report invalidates the settled cap", () => {
  for (const severity of ["MAJOR", "CRITICAL"]) {
    const { l, f } = settledLedger();
    l.report(f, { lane: "L3", cycle: 3, severity });
    const v = view(l.state, "F-002");
    assert.equal(v.must_fix, true, severity);
    assert.equal(v.capped_reason, null, severity);
    assert.equal(gateHolds(l.state).open, false, severity);
  }
});

test("P-6.1 linking an earlier cycle-1 coverage MAJOR invalidates the settled cap in both merge directions", () => {
  for (const direction of ["into-settled", "settled-into-earlier"]) {
    const { l, f } = settledLedger();
    const earlier = l.add("F-001", { cycle_added: 1, lane: "L2", coverage: true });
    if (direction === "into-settled") l.merge(f, earlier);
    else l.merge(earlier, f);
    const [d] = defectViews(l.state);
    assert.equal(d.must_fix, true, direction);
    assert.equal(d.capped_reason, null, direction);
    assert.equal(gateHolds(l.state).open, false, direction);
  }
});

test("P-6.1 linking a later MINOR finding keeps the settled cap in both merge directions", () => {
  for (const direction of ["into-settled", "settled-into-later"]) {
    const { l, f } = settledLedger();
    const later = l.add("F-003", { cycle_added: 3, lane: "L2", severity: "MINOR" });
    if (direction === "into-settled") l.merge(f, later);
    else l.merge(later, f);
    const [d] = defectViews(l.state);
    assert.equal(d.must_fix, false, direction);
    assert.equal(d.capped_reason, "fix_lock", direction);
    assert.equal(d.capped_settled.cycle, 2, direction);
    assert.equal(gateHolds(l.state).open, true, direction);
  }
});

test("P-6.1 adopted capped findings keep discretionary eligibility beside an eligible MINOR control", () => {
  const { l, f } = settledLedger();
  l.adopt(f);
  const control = l.add("F-003", { cycle_added: 3, severity: "MINOR" });
  l.adopt(control);
  const th = l.add("F-004", { cycle_added: 3, severity: "MAJOR", test_hardening: true });
  l.adopt(th);
  const minorHardening = l.add("F-005", { cycle_added: 3, severity: "MINOR", test_hardening: true });
  l.adopt(minorHardening);
  const out = discretionaryFindings(l.state, 5);
  assert.deepEqual(out.map((x) => [x.finding_id, x.disposition]).sort(),
    [["F-002", "scheduled"], ["F-003", "scheduled"], ["F-004", "scheduled"], ["F-005", "scheduled"]]);
  assert.deepEqual(discretionaryFindings(l.state, 0).map((x) => x.disposition), ["deferred", "deferred", "deferred", "deferred"]);
  assert.equal(gateHolds(l.state).open, true);
});

test("P-6.1 two separate settlements never pool their report keys across a merge, either direction", () => {
  for (const reverse of [false, true]) {
    const l = ledger({ cycle: 2, locked: [2, 3] });
    const earlier = l.add("F-001", { cycle_added: 2, lane: "L1", coverage: true });
    earlier.capped_settled = { cycle: 2, reason: "fix_lock", settled_report_keys: [planKey(2, "L1", earlier.seq, "MAJOR")] };
    l.state.cycle = 3;
    const later = l.add("F-002", { cycle_added: 3, lane: "L2", scope: "outside_diff" });
    later.capped_settled = { cycle: 3, reason: "fix_lock", settled_report_keys: [planKey(3, "L2", later.seq, "MAJOR")] };
    l.state.cycle = 4;
    assert.equal(gateHolds(l.state).open, true, `reverse=${reverse}`);
    if (reverse) l.merge(later, earlier);
    else l.merge(earlier, later);
    const [d] = defectViews(l.state);
    assert.equal(d.must_fix, true, `reverse=${reverse}`);
    assert.equal(d.capped_reason, null, `reverse=${reverse}`);
    assert.equal(gateHolds(l.state).open, false, `reverse=${reverse}`);
  }
});

test("P-5.3 an outside_diff tag given before the cycle's target was redeclared no longer caps", () => {
  const l = ledger({ cycle: 2, locked: [2] });
  l.state.review_targets = { 2: { from: "base", to: "first-fix", seq: ++l.state.event_seq } };
  l.add("F-001", { cycle_added: 2, scope: "outside_diff" });
  assert.equal(view(l.state, "F-001").capped_reason, "fix_lock");
  l.state.review_targets = { 2: { from: "base", to: "replacement-fix", seq: ++l.state.event_seq } };
  const v = view(l.state, "F-001");
  assert.equal(v.scope, "in_diff");
  assert.equal(v.severity, "MAJOR");
  assert.equal(v.capped_reason, null);
  assert.equal(gateHolds(l.state).open, false);
});

test("P-1.2 monotonic-pins rejects a testless module however its path is spelled", () => {
  const cwd = path.join(TEST_DIR, "..");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  for (const file of ["./server/gate-model.mjs", "test/../server/gate-model.mjs", "server//gate-model.mjs"]) {
    const r = spawnSync(process.execPath, [RUNNER, "--verify-files", file], { cwd, env, encoding: "utf8" });
    assert.equal(r.status, 1, `${file}\n${r.stdout}${r.stderr}`);
  }
});

test("P-1.2 monotonic-pins credits bare and colon pin titles, ignores a failing TODO, and reports a TAP summary", () => {
  const fx = writeFixtures();
  try {
    const titles = path.join(fx.dir, "titles.test.mjs");
    fs.writeFileSync(titles, 'import test from "node:test";\ntest("P-1.1", () => {});\ntest("P-1.2: check", () => {});\ntest("P-1.2(b)", () => {});\n');
    const ok = runner(["P-1", titles]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /^# pass 3$/m);
    assert.match(ok.stdout, /^# fail 0$/m);
    const lookalike = path.join(fx.dir, "lookalike.test.mjs");
    fs.writeFileSync(lookalike, 'import test from "node:test";\ntest("P-1.2 real", () => {});\ntest("P-10.1 other", () => {});\n');
    const notP1 = runner(["P-1", lookalike]);
    assert.equal(notP1.status, 1);
    assert.match(notP1.stderr, /no passing test for P-1\.1$/m);
    const todo = path.join(fx.dir, "todo.test.mjs");
    fs.writeFileSync(todo, 'import test from "node:test";\ntest("passes", () => {});\ntest("later", { todo: true }, () => { throw new Error("not yet"); });\n');
    const withTodo = runner(["--verify-files", todo]);
    assert.equal(withTodo.status, 0, withTodo.stderr);
    assert.match(withTodo.stdout, /^# pass 1$/m);
    const bad = runner(["--verify-files", fx.goodToo, fx.failing]);
    assert.equal(bad.status, 1);
    assert.doesNotMatch(bad.stdout, /^# fail 0$/m);
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("P-1.2 monotonic-pins --verify-family core also runs a newly added core-*.test.mjs", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "monotonic-core-"));
  try {
    const { script, testDir } = copyRunner(dir);
    for (const name of ["adaptive-empty-wave.test.mjs", "discretionary-budget.test.mjs", "release.test.mjs"])
      fs.writeFileSync(path.join(testDir, name), 'import test from "node:test";\ntest("passes", () => {});\n');
    fs.writeFileSync(path.join(testDir, "core-new.test.mjs"), 'import test from "node:test";\ntest("fails", () => { throw new Error("x"); });\n');
    const r = runner(["--verify-family", "core"], script);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /core-new\.test\.mjs/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P-1.2 monotonic-pins credits a directory or file only for a genuine leaf defined inside it", () => {
  const fx = writeFixtures();
  try {
    const testlessDir = path.join(fx.dir, "testless-only");
    fs.mkdirSync(testlessDir);
    fs.writeFileSync(path.join(testlessDir, "lib.test.mjs"), "export const x = 1;\n");
    const testless = runner(["--verify-files", testlessDir]);
    assert.equal(testless.status, 1, testless.stdout + testless.stderr);
    assert.ok(testless.stderr.includes(testlessDir), testless.stderr);

    const realDir = path.join(fx.dir, "real");
    fs.mkdirSync(realDir);
    fs.writeFileSync(path.join(realDir, "lib.test.mjs"), "export const x = 1;\n");
    fs.writeFileSync(path.join(realDir, "one.test.mjs"), 'import test from "node:test";\ntest("passes", () => {});\n');
    const real = runner(["--verify-files", realDir]);
    assert.equal(real.status, 0, real.stdout + real.stderr);
    assert.match(real.stdout, /^# pass 1$/m);

    const named = path.join(fx.dir, "named.test.mjs");
    fs.writeFileSync(named, `import test from "node:test";\ntest(${JSON.stringify(named)}, () => {});\n`);
    const titled = runner(["--verify-files", named]);
    assert.equal(titled.status, 0, titled.stdout + titled.stderr);

    const helper = path.join(fx.dir, "helper.mjs");
    fs.writeFileSync(helper, 'import test from "node:test";\nexport const register = () => test("from helper", () => {});\n');
    const viaHelper = path.join(fx.dir, "via-helper.test.mjs");
    fs.writeFileSync(viaHelper, 'import { register } from "./helper.mjs";\nregister();\n');
    const borrowed = runner(["--verify-files", viaHelper]);
    assert.equal(borrowed.status, 1, borrowed.stdout + borrowed.stderr);
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("P-1.2 monotonic-pins credits only test bodies written in the requested file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "monotonic-origin-"));
  try {
    const file = path.join(dir, "origin.test.mjs");
    fs.writeFileSync(file, [
      'import test from "node:test";',
      'import { helper } from "./helper.mjs";',
      "function named() {}",
      "const arrow = async () => {};",
      "const bound = helper.bind(null);",
      'test("inline", async (t) => {',
      '  await t.test("subtest", () => {});',
      "});",
      'test("named", named);',
      'test("arrow", arrow);',
      'test("imported", helper);',
      'test("bound", bound);',
      'const forward = (named) => test("forwarded", named);',
      'test("member", { fn() {} }.fn);',
      "",
    ].join("\n"));
    assert.deepEqual([...localBodyCallSites(file)].sort(), ["10:1", "6:1", "7:11", "9:1"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
