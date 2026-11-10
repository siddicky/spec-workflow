// Failure signatures and the delta verdict, shared by lane-iter (a lane's checks), wave-merge (the merge's
// Verification and local checks) and the server (record_wave_merge). One matcher, so a failure is never "pre-existing"
// in one place and "new" in another.
import fs from "node:fs";

// Failure signature of a check log (after OMC's feedback baseline): the lines that look like a failure,
// with colour codes, durations, timestamps, hex ids, tmp paths and line:col numbers masked, deduplicated
// and sorted. A later failure whose signatures are all in the baseline's is the same pre-existing
// failure, not a new one. Without failure-looking lines the last 20 lines stand in.
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const VOLATILE = [
  [/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, "<ts>"],
  [/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|seconds|m)\b/gi, "<dur>"],
  // A UUID before the hex rule: its 4-digit middle groups are too short for <hex>, so a per-run id in a
  // log line (a test's fresh user id) would otherwise make every run's signature unique.
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>"],
  [/\b[0-9a-f]{8,}\b/gi, "<hex>"],
  [/(?:\/private)?\/(?:tmp|var\/folders)\/[^\s:'"]+/g, "<tmp>"],
  // Runner summary counts ("3 failed, 120 passed", "Tests: 1 failed, 4 total", cargo's "3 passed; 1
  // failed"): adding or fixing an unrelated test changes them, which would re-charge a pre-existing
  // failure as new. Only counts next to a runner word are masked, never other numbers ("expected 3
  // got 4" stays distinct), and each failing test still shows up as its own line.
  [/\b\d+\s+(?:failed|failures?|passed|passing|skipped|errors?|errored|deselected|xfailed|xpassed|warnings?|ignored|measured|filtered out|pending|todo|total|tests?|suites?|snapshots?)\b/gi, (m) => m.replace(/^\d+/, "<n>")],
  // vitest's total after the counts ("Tests  22 failed | 2379 passed (2401)") grows with every added test.
  [/\b((?:passed|failed|skipped|todo)\s*)\(\d+\)/gi, "$1(<n>)"],
  // Per-run trace and span ids in structured log lines (Encore, OpenTelemetry).
  [/"(trace_id|span_id|parent_span_id|request_id|correlation_id|traceId|spanId)":"[^"]*"/g, '"$1":"<id>"'],
  [/:\d+(?::\d+)?\b/g, ":<n>"],
];
const FAILURE_LINE = /fail|error|assert|exception|traceback|panic|expected|✗|×|✕|\bE\s{2,}/i;
export function failureSignatures(logFile) {
  let text = "";
  try {
    text = fs.readFileSync(logFile, "utf8");
  } catch {
    return [];
  }
  const norm = (l) => VOLATILE.reduce((acc, [re, sub]) => acc.replace(re, sub), l.replace(ANSI, "")).trim();
  const lines = text.split("\n").map(norm).filter(Boolean);
  const failing = lines.filter((l) => FAILURE_LINE.test(l));
  return [...new Set(failing.length ? failing : lines.slice(-20))].sort().slice(0, 200);
}

// A check generated from a baselined Verification command carries `delta_of` (that command's index in the plan's
// Verification list) and, when the runner is handed it, `baseline_sigs` (the failure signatures the command had on
// the run's base). Such a check passes when it exits 0 OR it fails with no signature beyond the baseline's: fixing the
// new failures is the whole job, the old ones stay red. A timeout or a log with no failure signature is never judged
// by delta (a partial log proves nothing). Ordinary checks (no baseline_sigs) are returned unchanged.
export function applyDelta(check, row) {
  const { baseline_sigs: baseline, ...rest } = check;
  if (!Array.isArray(baseline)) return { ...rest, ...row };
  const base = { ...rest, ...row, baseline_count: baseline.length };
  if (row.exit === 0 || row.timed_out || !row.log) return base;
  const sigs = failureSignatures(row.log);
  if (!sigs.length) return base;
  const known = new Set(baseline);
  const new_sigs = sigs.filter((x) => !known.has(x));
  return { ...base, delta_ok: new_sigs.length === 0, new_sigs };
}
