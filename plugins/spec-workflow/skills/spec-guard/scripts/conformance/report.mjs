// The conformance report (model-conformance plan step 5, D13): conformance.json built from replay records, its verdict line,
// Conformance.md as a pure render of the JSON, and the part-by-part comparison `run.mjs --verify` uses. Pure functions.
import crypto from "node:crypto";
import os from "node:os";
import { canonicalJson, formatParams } from "./traces.mjs";
import { runResult } from "./replay.mjs";

export const SCHEMA_VERSION = 1;
export const GUARD = "guard-integrity KI-69";
export const TRANSITIONS_TOTAL = 1332;
export const RECORDER_REL = "plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs";
export const A1_RECORDER_SHA256 = "c851a3b62f91271f6bff45c5d4ee0d90a24ad20a890ccc2563d167e6daab17be";
export const A1_COMMIT = "00993ea2fb8e83e7057215d2cb02a70df46e598e";
export const MUTANT_IDS = ["M1", "M2", "M3", "M4", "M5", "M6"];
export const AD_IDS = ["AD-1", "AD-2", "AD-3"];
export const REPORT_KEYS = [
  "schema_version", "guard", "recorder", "model_dir_digest", "fixture",
  "base", "defects", "mutants", "rate", "control", "result", "verdict", "timing",
];
export const SHARED_KEYS = ["schema_version", "guard", "recorder", "model_dir_digest", "fixture"];
export const PARTS = ["base", ...MUTANT_IDS, "control"];

const NOT_ESTABLISHED = "not established: ";
const ATTEMPT_ID = /\d{8}T\d{6}Z-\d{3,}/g;

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

/** sha256 of the trace ids, in order, joined by "\n". */
export const traceIdsSha256 = (ids) => sha256(ids.join("\n"));

/** The trace id of each record, in order. */
const idsOf = (records) => records.map((r) => r.id);

/** A record whose sandbox setup failed before any step ran or any recorder started: reported, but never run. */
const neverStarted = (r) => r.result === "inconclusive" && r.steps_run === 0 && !(r.exits?.length)
  && String(r.reason ?? "").startsWith("sandbox setup");

/** The records of the traces actually run, in order. */
const startedRecords = (records) => records.filter((r) => !neverStarted(r));

/** The fields every part shares: schema version, guard, recorder binding, model digest and fixture digests. */
export function sharedFields({ recorderSha256, modelDirDigest, normalSha256, brokenSha256 }) {
  return {
    schema_version: SCHEMA_VERSION,
    guard: GUARD,
    recorder: { path: RECORDER_REL, sha256: recorderSha256, commit: recorderSha256 === A1_RECORDER_SHA256 ? A1_COMMIT : null },
    model_dir_digest: modelDirDigest,
    fixture: { normal_sha256: normalSha256, broken_sha256: brokenSha256 },
  };
}

const withoutAttemptIds = (value) => {
  if (typeof value === "string") return value.replace(ATTEMPT_ID, "<attempt>");
  if (Array.isArray(value)) return value.map(withoutAttemptIds);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutAttemptIds(v)]));
  return value;
};

const actionText = (action, params) => `${action}(${formatParams(params ?? {})})`;

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The KI id of the known-issues row whose Trigger cell contains `conformance <trace> step <step>` followed by a non-digit or the
 * end of the cell, or null.
 */
export function knownIssueFor(knownIssuesText, trace, step) {
  const token = new RegExp(`conformance ${escapeRegExp(trace)} step ${step}(?!\\d)`);
  for (const line of (knownIssuesText ?? "").split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 5 || !/^KI-\d+$/.test(cells[1])) continue;
    if (token.test(cells[3])) return cells[1];
  }
  return null;
}

/** The ledger entries of a record with the step record each belongs to (ledger entry k is step k + 1). */
const executedSteps = (record) => (record.ledger ?? []).map((entry, k) => ({
  ...entry,
  step: k + 1,
  ops: (record.step_records ?? []).find((s) => s.step === k + 1)?.ops ?? null,
}));

const isTruncated = (r) => r.result !== "inconclusive" && (r.truncated || r.steps_run < r.steps);

function resultCounts(records) {
  const counts = { conforms: 0, admitted: 0, discrepancy: 0, truncated: 0, inconclusive: 0 };
  for (const r of records) {
    if (r.result === "inconclusive") counts.inconclusive += 1;
    else if (isTruncated(r)) counts.truncated += 1;
    else if (r.result === "discrepancy") counts.discrepancy += 1;
    else if (r.result === "admitted divergence") counts.admitted += 1;
    else counts.conforms += 1;
  }
  return counts;
}

/** sha256 of the canonical JSON of the abstract state observed after the record's last step, or null when no step ran. */
export const endStateSha256 = (record) => (record.end_state ? sha256(canonicalJson(record.end_state)) : null);

const TEARDOWN_EXIT = /^teardown@(\d+)$/;
const SIGNAL_EXIT = /^signal (\S+) after (\d+) ops$/;

/**
 * A replay exit in the E4 encoding: a harness teardown kill before the recorder's k-th watched operation is `crash@<k>`, and a
 * death by signal is `rc <128 + signal number> after <n> ops`, the shell's exit status for that signal.
 */
export function e4Exit(exit) {
  const teardown = TEARDOWN_EXIT.exec(exit);
  if (teardown) return `crash@${teardown[1]}`;
  const signal = SIGNAL_EXIT.exec(exit);
  if (signal) return `rc ${128 + (os.constants.signals[signal[1]] ?? 0)} after ${signal[2]} ops`;
  return exit;
}

function traceEntry(record) {
  const entry = {
    id: record.id,
    result: record.result,
    steps_run: record.steps_run,
    steps: record.steps,
    exits: (record.exits ?? []).map(e4Exit),
    end_state_sha256: endStateSha256(record),
  };
  if (record.discrepancies?.length) {
    entry.discrepancies = record.discrepancies.map((d) => ({ step: d.step, action: actionText(d.action, d.params), fields: [...(d.fields ?? [])] }));
  }
  if (record.admitted?.length) entry.admitted = record.admitted.map((a) => ({ ad: a.ad, step: a.step }));
  if (record.reason !== undefined) entry.reason = record.reason;
  return entry;
}

const sortedCounts = (map) => Object.fromEntries([...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, set]) => [k, set.size]));

function coverage(fixture, records) {
  const replayed = new Set();
  const byAction = new Map();
  const noOperation = new Map();
  const crash = new Set();
  const add = (map, key, edge) => { if (!map.has(key)) map.set(key, new Set()); map.get(key).add(edge); };
  for (const record of records) {
    for (const step of executedSteps(record)) {
      const action = fixture.edges[step.edge]?.action ?? "unknown";
      replayed.add(step.edge);
      add(byAction, action, step.edge);
      if (action === "Crash") crash.add(step.edge);
      else if (Array.isArray(step.ops) && step.ops.length === 0) add(noOperation, action, step.edge);
    }
  }
  return { replayed: replayed.size, total: TRANSITIONS_TOTAL, by_action: sortedCounts(byAction), no_operation: sortedCounts(noOperation), crash: crash.size };
}

/** The number of Crash steps in the records' executed-step ledgers. */
export const crashSteps = (fixture, records) =>
  records.reduce((n, r) => n + executedSteps(r).filter((s) => fixture.edges[s.edge]?.action === "Crash").length, 0);

/** The verdict line from the base result, the replayed edge count, the traces run and the recorder sha256. */
export function verdictLine({ result, replayed, tracesRun, recorderSha256 }) {
  if (result === "conforms" && replayed === TRANSITIONS_TOTAL) {
    return `conformance tested: ${tracesRun} traces, ${replayed}/${TRANSITIONS_TOTAL} transitions, 0 discrepancies at ${String(recorderSha256).slice(0, 12)}`;
  }
  const cause = result !== "conforms"
    ? (result.startsWith(NOT_ESTABLISHED) ? result.slice(NOT_ESTABLISHED.length) : result)
    : `${replayed}/${TRANSITIONS_TOTAL} transitions replayed`;
  return `conformance not established: ${cause}`;
}

/**
 * The base part from the Normal fixture and the base replay records (in trace order): {base, defects, result, verdict}.
 * Every count is derived from the records, never from the fixture's counts.
 */
export function basePart({ fixture, records, recorderSha256, knownIssues = "" }) {
  const admitted = Object.fromEntries(AD_IDS.map((id) => [id, 0]));
  for (const r of records) for (const a of r.admitted ?? []) if (a.ad in admitted) admitted[a.ad] += 1;
  const run = startedRecords(records);
  const base = {
    traces_total: fixture.traces.length,
    traces_run: run.length,
    trace_ids_sha256: traceIdsSha256(idsOf(run)),
    results: resultCounts(records),
    crash_steps: crashSteps(fixture, records),
    traces: records.map(traceEntry),
    admitted_divergences: admitted,
    coverage: coverage(fixture, records),
  };
  const defects = records.flatMap((r) => (r.discrepancies ?? []).map((d) => ({
    trace: r.id,
    step: d.step,
    action: actionText(d.action, d.params),
    expected: withoutAttemptIds(d.expected),
    observed: withoutAttemptIds(d.observed),
    ki: knownIssueFor(knownIssues, r.id, d.step),
  })));
  const result = runResult(records);
  const verdict = verdictLine({ result, replayed: base.coverage.replayed, tracesRun: base.traces_run, recorderSha256 });
  return { base, defects, result, verdict };
}

/** A mutant's fields from its replay records: detected when some trace ends in a discrepancy, `first` the lowest such trace. */
export function mutantFields({ records, recorderSha256 }) {
  const t = records.find((r) => r.result === "discrepancy");
  const first = t ? { trace: t.id, step: t.discrepancies[0].step } : null;
  const run = startedRecords(records);
  return {
    recorder_sha256: recorderSha256,
    traces_run: run.length,
    trace_ids_sha256: traceIdsSha256(idsOf(run)),
    detected: first !== null,
    first,
  };
}

/** The detection rate `<detected>/6` of a mutants object. */
export const rateOf = (mutants) => `${MUTANT_IDS.filter((id) => mutants?.[id]?.detected === true).length}/${MUTANT_IDS.length}`;

/** The positive control's fields from controlRun's result. */
export function controlFields({ records, masquerade }) {
  const run = startedRecords(records);
  return { traces_run: run.length, trace_ids_sha256: traceIdsSha256(idsOf(run)), masquerade };
}

const mean = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
const crashesIn = (exits) => exits.filter((e) => e.startsWith("crash@")).length;
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The timing object from the stepped base run ({records, durations, total_ms}) and the unpaused run ({records, durations,
 * total_ms}, each record {id, exits, end_state}, in base order): `measured` only when every base trace ran all its steps and the
 * unpaused run replayed the same traces with the same exits and end states; otherwise `unavailable` with the reason.
 */
export function timingFields({ stepped, unpaused }) {
  const unavailable = (reason) => ({ status: "unavailable", reason });
  const incomplete = stepped.records.find((r) => r.steps_run < r.steps);
  if (incomplete) return unavailable(`base not complete: ${incomplete.id}`);
  const differs = (id) => unavailable(`trace ${id}: exits or end state differ`);
  for (let i = 0; i < Math.max(stepped.records.length, unpaused.records.length); i++) {
    const r = stepped.records[i];
    const u = unpaused.records[i];
    if (!r || !u || u.id !== r.id || !sameList(u.exits ?? [], r.exits ?? []) || endStateSha256(u) !== endStateSha256(r)) {
      return differs((r ?? u).id);
    }
  }
  return {
    status: "measured",
    total_ms: Math.round(stepped.total_ms),
    per_trace_mean_ms: mean(stepped.durations),
    per_trace_max_ms: Math.round(Math.max(0, ...stepped.durations)),
    unpaused_total_ms: Math.round(unpaused.total_ms),
    unpaused_per_trace_mean_ms: mean(unpaused.durations),
    unpaused_traces: unpaused.records.length,
    unpaused_crashes: unpaused.records.reduce((n, r) => n + crashesIn(r.exits ?? []), 0),
    unpaused_trace_ids_sha256: traceIdsSha256(idsOf(unpaused.records)),
    exits_match: true,
  };
}

/** conformance.json in key order from the shared fields and every part. */
export function buildReport({ shared, base, mutants, control, timing }) {
  const orderedMutants = Object.fromEntries(MUTANT_IDS.map((id) => [id, mutants[id]]));
  return {
    ...shared,
    base: base.base,
    defects: base.defects,
    mutants: orderedMutants,
    rate: rateOf(orderedMutants),
    control,
    result: base.result,
    verdict: base.verdict,
    timing,
  };
}

/** The top-level keys a part owns besides the shared ones (`mutants` stands for `mutants.<id>` of a mutant part). */
export const partKeys = (part) => (part === "base" ? ["base", "defects", "result", "verdict"]
  : MUTANT_IDS.includes(part) ? ["mutants"] : part === "control" ? ["control"] : []);

const display = (v) => (v === undefined ? "absent" : JSON.stringify(v));

function deepDiff(a, b, at) {
  const here = (k) => (at ? `${at}.${k}` : String(k));
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = deepDiff(a[i], b[i], here(i));
      if (d) return d;
    }
    return null;
  }
  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (isObj(a) && isObj(b)) {
    for (const k of [...Object.keys(a), ...Object.keys(b).filter((k) => !Object.hasOwn(a, k))]) {
      const d = deepDiff(a[k], b[k], here(k));
      if (d) return d;
    }
    return null;
  }
  return Object.is(a, b) ? null : { path: at, expected: a, replay: b };
}

/**
 * The first field, in key order, where `replay` differs from `expected` for `part`: the top-level key set, the mutants key set,
 * the shared fields, the part's own fields and `rate` re-derived from the expected report's mutants. `timing` is never compared.
 * With `partReplayed: false` the walk stops before the part's first own field (the part has not been replayed yet).
 * Returns {path, expected, replay, message} or null.
 */
export function firstDifference(expected, replay, part, { partReplayed = true } = {}) {
  const found = (d) => ({ ...d, message: `${d.path} differs (expected ${display(d.expected)}, replay ${display(d.replay)})` });
  const expectedKeys = Object.keys(expected ?? {});
  for (const k of expectedKeys) if (!REPORT_KEYS.includes(k)) return found({ path: k, expected: expected[k], replay: undefined });
  for (const k of REPORT_KEYS) if (!expectedKeys.includes(k)) return found({ path: k, expected: undefined, replay: replay[k] });
  const mutants = expected.mutants;
  const mutantKeys = mutants && typeof mutants === "object" && !Array.isArray(mutants) ? Object.keys(mutants) : [];
  for (const k of mutantKeys) if (!MUTANT_IDS.includes(k)) return found({ path: `mutants.${k}`, expected: mutants[k], replay: undefined });
  for (const id of MUTANT_IDS) if (!mutantKeys.includes(id)) return found({ path: `mutants.${id}`, expected: undefined, replay: replay.mutants?.[id] });
  const own = partKeys(part);
  for (const k of REPORT_KEYS) {
    if (k === "timing") continue;
    if (k === "rate") {
      const derived = rateOf(expected.mutants);
      if (expected.rate !== derived) return found({ path: "rate", expected: expected.rate, replay: derived });
      continue;
    }
    if (SHARED_KEYS.includes(k)) {
      const d = deepDiff(expected[k], replay[k], k);
      if (d) return found(d);
      continue;
    }
    if (!own.includes(k)) continue;
    if (!partReplayed) return null;
    const d = k === "mutants" ? deepDiff(expected.mutants[part], replay.mutants?.[part], `mutants.${part}`) : deepDiff(expected[k], replay[k], k);
    if (d) return found(d);
  }
  return null;
}

const cell = (v) => String(v ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const table = (headers, rows) => [
  `| ${headers.join(" | ")} |`,
  `|${headers.map(() => "---").join("|")}|`,
  ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`),
].join("\n");
const json = (v) => (v === null || v === undefined ? "none" : typeof v === "string" ? v : JSON.stringify(v));
const firstText = (f) => (f ? `${f.trace} step ${f.step}` : "not detected");

/** Conformance.md: the verdict line, then a table per part. A pure function of conformance.json. */
export function render(report) {
  const b = report.base ?? {};
  const cov = b.coverage ?? {};
  const t = report.timing ?? {};
  const actions = [...new Set([...Object.keys(cov.by_action ?? {}), ...Object.keys(cov.no_operation ?? {})])].sort();
  const sections = [
    report.verdict,
    "# Conformance: guard-integrity KI-69 (E4)",
    "Generated by `plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs --part all` from `conformance.json`; never edited by hand.",
    "## Bindings",
    table(["Field", "Value"], [
      ["guard", report.guard],
      ["schema_version", report.schema_version],
      ["recorder.path", report.recorder?.path],
      ["recorder.sha256", report.recorder?.sha256],
      ["recorder.commit", json(report.recorder?.commit)],
      ["model_dir_digest", report.model_dir_digest],
      ["fixture.normal_sha256", report.fixture?.normal_sha256],
      ["fixture.broken_sha256", report.fixture?.broken_sha256],
      ["result", report.result],
    ]),
    "## Base (Normal.cfg, unmutated recorder)",
    table(["Field", "Value"], [
      ["traces_total", b.traces_total],
      ["traces_run", b.traces_run],
      ["trace_ids_sha256", b.trace_ids_sha256],
      ...Object.entries(b.results ?? {}).map(([k, v]) => [`results.${k}`, v]),
      ["crash_steps", b.crash_steps],
      ...Object.entries(b.admitted_divergences ?? {}).map(([k, v]) => [`admitted_divergences.${k}`, v]),
    ]),
    "## Transition coverage",
    `${cov.replayed}/${cov.total} non-stutter transitions replayed; ${cov.crash} Crash transitions executed by the harness's kill.`,
    table(["Action", "Transitions replayed", "With no recorder file operation"], actions.map((a) => [a, cov.by_action?.[a] ?? 0, cov.no_operation?.[a] ?? 0])),
    "## Defects (base discrepancies)",
    (report.defects ?? []).length
      ? table(["Trace", "Step", "Action", "Expected", "Observed", "KI"], report.defects.map((d) => [d.trace, d.step, d.action, json(d.expected), json(d.observed), json(d.ki)]))
      : "None.",
    "## Mutants",
    `Detection rate ${report.rate}.`,
    table(["Mutant", "Recorder sha256", "Traces run", "Detected", "First detection"], MUTANT_IDS.map((id) => {
      const m = report.mutants?.[id] ?? {};
      return [id, m.recorder_sha256, m.traces_run, m.detected, firstText(m.first)];
    })),
    "## Positive control (M1 on Broken.cfg)",
    table(["Field", "Value"], [
      ["traces_run", report.control?.traces_run],
      ["trace_ids_sha256", report.control?.trace_ids_sha256],
      ["masquerade", report.control?.masquerade ? `${report.control.masquerade.trace} step ${report.control.masquerade.step}` : "none"],
    ]),
    "## Timing (not re-derived)",
    table(["Field", "Value"], Object.entries(t).map(([k, v]) => [k, json(v)])),
    "## Traces",
    table(["Trace", "Result", "Steps", "Exits", "End state sha256", "Notes"], (b.traces ?? []).map((tr) => [
      tr.id,
      tr.result,
      `${tr.steps_run}/${tr.steps}`,
      tr.exits.join(", "),
      json(tr.end_state_sha256),
      [
        ...(tr.admitted ?? []).map((a) => `${a.ad} step ${a.step}`),
        ...(tr.discrepancies ?? []).map((d) => `discrepancy step ${d.step} ${d.action} (${d.fields.join(", ")})`),
        ...(tr.reason !== undefined ? [tr.reason] : []),
      ].join("; "),
    ])),
  ];
  return `${sections.join("\n\n")}\n`;
}
