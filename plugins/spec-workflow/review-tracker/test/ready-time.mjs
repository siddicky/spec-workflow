// Ready-work timing (server/ready-time.mjs): the intervals where a run waited for the orchestrator, derived from the
// event log or read from explicit records, and the helpers the server will use to write those records.
// Pure functions, so the fixtures here are plain objects built from the event vocabulary impl.mjs writes; two of them
// are real event strings of a finished build. No dependency on that run's files.
import assert from "node:assert/strict";
import { readyIntervals, readySummary, readyBrief, analyzeReady, classifyEvent, markReady, markClaimed, recordEvent, setPause, clearPause, READY_LOG_CAP, PAUSES_CAP } from "../server/ready-time.mjs";

let passed = 0;
let failed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL: ${name}`);
    console.log(String(err?.stack ?? err).split("\n").map((l) => `    ${l}`).join("\n"));
  }
};

const T0 = Date.parse("2026-11-20T10:00:00.000Z");
const MIN = 60000;
const at = (min) => new Date(T0 + min * MIN).toISOString();
const ev = (min, what) => ({ ts: at(min), cycle: 1, what });
const run = (events, extra = {}) => ({ kind: "implement", status: "closed", run_id: "i-test", created_at: events[0]?.ts, events, lanes: [], ...extra });
const real = (rows) => rows.map(([ts, what]) => ({ ts, cycle: 0, what }));
const near = (got, want, tol = 0.02, msg = "") => assert.ok(Math.abs(got - want) <= tol, `${msg} expected ${want}, got ${got}`);
const ready = (s) => s.ready_minutes.orchestrator + s.ready_minutes.paused + s.ready_minutes.decision;
const identity = (s) => near(s.worker_minutes + ready(s) + s.other_minutes, s.total_wall_minutes, 0.03, "worker + ready + other == wall:");
const kind = (iv, k) => iv.filter((r) => r.ready_kind === k);
const brief = (iv) => iv.map((r) => [r.ready_kind, r.claim_kind, r.minutes, r.waiting_on]);

// Real event strings of a 3-repo, 10-wave build, verbatim, from the run start through L-3 iteration 4
// assigned: two lanes in wave 1, a merge assigned three times with one record, a remote hold, a HELD gate, and the
// 2 h 42 min wait after the L-3 PARTIAL verdict.
const REAL_HEAD = [
  ["2026-11-20T20:19:16.638Z", "implementation run created over 3 repos (api, web, app): 9 tasks, 1 merge checks, 3 verification commands"],
  ["2026-11-20T20:19:20.280Z", "wave 1 routed: picked T-1, T-4"],
  ["2026-11-20T20:19:22.166Z", "lane L-1 (T-1) iteration 1 assigned"],
  ["2026-11-20T20:19:22.732Z", "lane L-2 (T-4) iteration 1 assigned"],
  ["2026-11-20T20:27:25.326Z", "lane L-1 iteration 1 recorded: all checks passed -> attesting"],
  ["2026-11-20T20:27:26.886Z", "lane L-1 attest assigned to codex on 7f20ed3808"],
  ["2026-11-20T20:28:33.428Z", "lane L-1 attested PARTIAL by codex -> checking"],
  ["2026-11-20T20:30:04.227Z", "lane L-1 (T-1) iteration 2 assigned"],
  ["2026-11-20T20:31:31.298Z", "lane L-1 iteration 2 recorded: all checks passed -> attesting"],
  ["2026-11-20T20:31:33.120Z", "lane L-1 attest assigned to codex on 7f20ed3808"],
  ["2026-11-20T20:32:28.258Z", "lane L-1 attested PARTIAL by codex -> checking"],
  ["2026-11-20T20:32:46.403Z", "lane L-1 (T-1) iteration 3 assigned"],
  ["2026-11-20T20:34:08.448Z", "lane L-1 iteration 3 recorded: all checks passed -> attesting"],
  ["2026-11-20T20:34:10.157Z", "lane L-1 attest assigned to codex on 7f20ed3808"],
  ["2026-11-20T20:35:13.722Z", "lane L-1 attested FIXED by codex -> done"],
  ["2026-11-20T20:35:41.731Z", "lane L-2 iteration 1 recorded: all checks passed -> attesting"],
  ["2026-11-20T20:35:43.729Z", "lane L-2 attest assigned to codex on ec7c374282"],
  ["2026-11-20T20:36:25.157Z", "lane L-2 attested PARTIAL by codex -> checking"],
  ["2026-11-20T20:36:35.008Z", "lane L-2 (T-4) iteration 2 assigned"],
  ["2026-11-20T20:39:30.667Z", "lane L-2 iteration 2 recorded: all checks passed -> attesting"],
  ["2026-11-20T20:39:32.599Z", "lane L-2 attest assigned to codex on f934860d52"],
  ["2026-11-20T20:40:14.178Z", "lane L-2 attested PARTIAL by codex -> checking"],
  ["2026-11-20T20:40:24.705Z", "lane L-2 (T-4) iteration 3 assigned"],
  ["2026-11-20T20:43:06.349Z", "lane L-2 iteration 3 recorded: all checks passed -> attesting"],
  ["2026-11-20T20:43:08.048Z", "lane L-2 attest assigned to codex on bdd50eaef3"],
  ["2026-11-20T20:43:49.190Z", "lane L-2 attested FIXED by codex -> done"],
  ["2026-11-20T20:43:51.066Z", "wave 1 merge assigned: L-1, L-2"],
  ["2026-11-20T20:46:10.057Z", "wave 1 merge assigned: L-1, L-2"],
  ["2026-11-20T23:38:40.066Z", "wave 1 merge assigned: L-1, L-2"],
  ["2026-11-20T23:42:18.359Z", "wave 1 merge recorded: 2 merged, 0 conflicts, 1 failing checks; remote evidence held"],
  ["2026-11-20T23:42:54.443Z", "remote incident 56fa5586f1221d15a104955226f02c38a626e3c2c0eb8d88056a65759dd45167 resolved external_movement"],
  ["2026-11-20T23:43:04.372Z", "remote incident 828f467fdf0c70cf3b7defc99fb1c2212bb70899e6309d31aa81da3b2c4c14a3 resolved external_movement"],
  ["2026-11-20T23:43:06.344Z", "remote incident 786d3b96e9d0b3cc7063d72ed792a5d0ec57d463435ff8f3e00eed1933bb2909 resolved external_movement"],
  ["2026-11-20T23:43:14.417Z", "wave 1 verification retry 1"],
  ["2026-11-20T23:43:14.493Z", "wave 1 merge assigned: (no lanes)"],
  ["2026-11-20T23:45:33.848Z", "wave 1 merge recorded: 0 merged, 0 conflicts, 0 failing checks"],
  ["2026-11-20T23:45:41.465Z", "gate run r-7cdc3a64-096b-4048-8761-31c431b24fa2 created"],
  ["2026-11-20T23:45:41.600Z", "wave 1 gate cycle 1 created (full gate: 1520 changed lines > 150)"],
  ["2026-11-20T23:55:02.514Z", "wave 1 gate recorded: HELD, 2 new task(s)"],
  ["2026-11-20T23:55:10.864Z", "task T-11 resolved superseded_by by T-5"],
  ["2026-11-20T23:55:15.235Z", "wave 2 routed: picked T-2, T-10"],
  ["2026-11-20T23:55:19.956Z", "lane L-3 (T-2) iteration 1 assigned"],
  ["2026-11-20T23:55:24.574Z", "lane L-4 (T-10) iteration 1 assigned"],
  ["2026-11-20T23:59:03.616Z", "lane L-4 iteration 1 recorded: all checks passed -> attesting"],
  ["2026-11-20T23:59:06.320Z", "lane L-4 attest assigned to codex on 28e58d6edc"],
  ["2026-11-20T23:59:38.886Z", "lane L-4 attested FIXED by codex -> done"],
  ["2026-11-21T00:05:17.794Z", "lane L-3 iteration 1 recorded: all checks passed -> attesting"],
  ["2026-11-21T00:05:20.244Z", "lane L-3 attest assigned to codex on 08efe59073"],
  ["2026-11-21T00:06:18.706Z", "lane L-3 attested PARTIAL by codex -> checking"],
  ["2026-11-21T00:06:26.379Z", "lane L-3 (T-2) iteration 2 assigned"],
  ["2026-11-21T00:11:21.443Z", "lane L-3 iteration 2 recorded: all checks passed -> attesting"],
  ["2026-11-21T00:11:30.129Z", "lane L-3 attest assigned to codex on dd8a23acdf"],
  ["2026-11-21T00:12:09.989Z", "lane L-3 attested PARTIAL by codex -> checking"],
  ["2026-11-21T00:12:21.570Z", "lane L-3 (T-2) iteration 3 assigned"],
  ["2026-11-21T00:18:17.079Z", "lane L-3 iteration 3 recorded: all checks passed -> attesting"],
  ["2026-11-21T00:18:19.474Z", "lane L-3 attest assigned to codex on b1e5f7c28b"],
  ["2026-11-21T00:19:28.163Z", "lane L-3 attested PARTIAL by codex -> checking"],
  ["2026-11-21T03:01:40.994Z", "lane L-3 (T-2) iteration 4 assigned"],
];
// The same run from wave 9 on: lane L-17 returned at 08:50:21 and the next tracker action was 11 h 12 min later.
const REAL_TAIL = [
  ["2026-11-21T08:30:45.343Z", "wave 9 routed: picked T-8"],
  ["2026-11-21T08:30:54.726Z", "lane L-17 (T-8) iteration 1 assigned"],
  ["2026-11-21T08:32:50.292Z", "lane L-17 iteration 1 recorded: all checks passed -> attesting"],
  ["2026-11-21T08:32:52.575Z", "lane L-17 attest assigned to codex on 575a5ba4f8"],
  ["2026-11-21T08:33:32.911Z", "lane L-17 attested PARTIAL by codex -> checking"],
  ["2026-11-21T08:33:43.483Z", "lane L-17 (T-8) iteration 2 assigned"],
  ["2026-11-21T08:35:58.511Z", "lane L-17 iteration 2 recorded: all checks passed -> attesting"],
  ["2026-11-21T08:36:00.704Z", "lane L-17 attest assigned to codex on deb776aab7"],
  ["2026-11-21T08:37:51.076Z", "lane L-17 attested PARTIAL by codex -> checking"],
  ["2026-11-21T08:38:01.489Z", "lane L-17 (T-8) iteration 3 assigned"],
  ["2026-11-21T08:41:48.869Z", "lane L-17 iteration 3 recorded: all checks passed -> attesting"],
  ["2026-11-21T08:41:51.440Z", "lane L-17 attest assigned to codex on de89f75448"],
  ["2026-11-21T08:43:11.850Z", "lane L-17 attested PARTIAL by codex -> checking"],
  ["2026-11-21T08:43:24.637Z", "lane L-17 (T-8) iteration 4 assigned"],
  ["2026-11-21T08:45:56.863Z", "lane L-17 iteration 4 recorded: all checks passed -> attesting"],
  ["2026-11-21T08:45:59.148Z", "lane L-17 attest assigned to codex on eaa6e5f9d1"],
  ["2026-11-21T08:46:46.266Z", "lane L-17 attested PARTIAL by codex -> checking"],
  ["2026-11-21T08:46:55.747Z", "lane L-17 (T-8) iteration 5 assigned"],
  ["2026-11-21T08:49:04.543Z", "lane L-17 iteration 5 recorded: all checks passed -> attesting"],
  ["2026-11-21T08:49:06.721Z", "lane L-17 attest assigned to codex on 80422ebaef"],
  ["2026-11-21T08:50:21.030Z", "lane L-17 attested PARTIAL by codex -> returned"],
  ["2026-11-21T20:01:53.183Z", "wave 9 merge assigned: (no lanes)"],
  ["2026-11-21T20:06:12.614Z", "wave 9 merge recorded: 0 merged, 0 conflicts, 0 failing checks"],
  ["2026-11-21T20:06:18.542Z", "wave 9 gate: no review (the wave landed nothing (integration head app unchanged) and no finding awaits a FIXED attestation)"],
  ["2026-11-21T20:06:25.253Z", "wave 9 gate recorded: OPEN without a review (standing verdict of cycle 7)"],
  ["2026-11-21T20:06:28.087Z", "wave 10 routed: picked T-8"],
  ["2026-11-21T20:06:35.309Z", "lane L-18 (T-8) iteration 1 assigned"],
  ["2026-11-21T20:08:57.338Z", "lane L-18 iteration 1 recorded: all checks passed -> attesting"],
  ["2026-11-21T20:09:04.419Z", "lane L-18 attest assigned to codex on 55efc5343e"],
  ["2026-11-21T20:09:51.230Z", "lane L-18 attested PARTIAL by codex -> checking"],
  ["2026-11-21T20:09:59.459Z", "lane L-18 (T-8) iteration 2 assigned"],
  ["2026-11-21T20:12:04.235Z", "lane L-18 iteration 2 recorded: all checks passed -> attesting"],
  ["2026-11-21T20:12:06.440Z", "lane L-18 attest assigned to codex on 329994f3e9"],
  ["2026-11-21T20:13:09.417Z", "lane L-18 attested PARTIAL by codex -> checking"],
  ["2026-11-21T20:13:18.756Z", "lane L-18 (T-8) iteration 3 assigned"],
  ["2026-11-21T20:16:30.833Z", "lane L-18 iteration 3 recorded: all checks passed -> attesting"],
  ["2026-11-21T20:16:33.078Z", "lane L-18 attest assigned to codex on 90a481d473"],
  ["2026-11-21T20:17:33.149Z", "lane L-18 attested PARTIAL by codex -> checking"],
  ["2026-11-21T20:17:42.007Z", "lane L-18 (T-8) iteration 4 assigned"],
  ["2026-11-21T20:20:07.355Z", "lane L-18 iteration 4 recorded: all checks passed -> attesting"],
  ["2026-11-21T20:20:09.848Z", "lane L-18 attest assigned to codex on 1602f3169e"],
  ["2026-11-21T20:21:19.100Z", "lane L-18 attested PARTIAL by codex -> checking"],
  ["2026-11-21T20:21:29.935Z", "lane L-18 (T-8) iteration 5 assigned"],
  ["2026-11-21T20:25:42.041Z", "lane L-18 iteration 5 recorded: all checks passed -> attesting"],
  ["2026-11-21T20:25:44.374Z", "lane L-18 attest assigned to codex on 8f8ca9f656"],
  ["2026-11-21T20:26:27.721Z", "lane L-18 attested PARTIAL by codex -> returned"],
  ["2026-11-21T20:26:38.174Z", "wave 10 merge assigned: (no lanes)"],
  ["2026-11-21T20:30:46.150Z", "wave 10 merge recorded: 0 merged, 0 conflicts, 0 failing checks"],
  ["2026-11-21T20:30:52.355Z", "wave 10 gate: no review (the wave landed nothing (integration head app unchanged) and no finding awaits a FIXED attestation)"],
  ["2026-11-21T20:30:52.747Z", "wave 10 gate recorded: OPEN without a review (standing verdict of cycle 7)"],
  ["2026-11-21T20:30:59.400Z", "run closed: wave_cap"],
];

// ---------------------------------------------------------------------------------------------------------------
// vocabulary
// ---------------------------------------------------------------------------------------------------------------
const VOCAB = [
  ["implementation run created: 9 tasks, 1 merge checks, 3 verification commands", "created"],
  ["implementation run created over 3 repos (a, b, c): 9 tasks, 1 merge checks, 3 verification commands", "created"],
  ["resumed by create_impl_run", "resumed"],
  ["wave 3 routed: picked T-3, T-9", "wave_routed"],
  ["wave 4 routed: merge-only", "merge_only_routed"],
  ["wave 4 routed: merge-only, retrying L-1, verifying (no task is open)", "merge_only_routed"],
  ["route_wave: nothing ready, no wave opened (blocked: T-3 on T-1)", "route_blocked"],
  ["lane L-1 (T-1) iteration 1 assigned", "iteration_assigned"],
  ["lane L-1 iteration 1 recorded: all checks passed -> attesting", "iteration_recorded"],
  ["lane L-6 iteration 1 recorded: 1 failing -> checking", "iteration_recorded"],
  ["lane L-7 iteration 1 recorded: all checks passed -> returned", "iteration_recorded"],
  ["lane L-1 attest assigned to codex on 7f20ed3808", "attest_assigned"],
  ["lane L-1 attested PARTIAL by codex -> checking", "attested"],
  ["lane L-16 attested NOT-FIXED by codex -> checking", "attested"],
  ["lane L-2 attested FIXED by codex -> done", "attested"],
  ["lane L-17 attested PARTIAL by codex -> returned", "attested"],
  // the red-first phase (removed in 1.15.0); runs recorded before then still carry these
  ["lane L-1 (T-1) red iteration 1 (run 1) assigned", "iteration_assigned"],
  ["lane L-1 red iteration 1 (run 1) recorded: valid red -> attesting", "iteration_recorded"],
  ["lane L-1 red iteration 2 (run 3) recorded: 2 red rule(s) broken -> checking", "iteration_recorded"],
  ["lane L-1 red review assigned to codex on 7f20ed3808", "attest_assigned"],
  ["lane L-1 dispute review assigned to codex on 7f20ed3808", "attest_assigned"],
  ["lane L-1 red review OK by codex -> green phase, checking", "attested"],
  ["lane L-1 red review WEAK by codex -> red phase, checking", "attested"],
  ["lane L-1 dispute ruling by codex: P-1 UPHELD -> checking", "attested"],
  ["lane L-1 attestation not recorded: flag(s) F-1 unanswered — re-attest", "attest_unanswered"],
  ["lane L-1 reset while checking: lane and task T-1 returned to routing", "lane_reset_returned"],
  ["lane L-1 reset (iteration 2, 1 process group(s) killed)", "lane_reset"],
  ["lane port not reserved (EADDRINUSE); L-3 uses 4003, which another open run may also use", "port_not_reserved"],
  ["wave 1 merge assigned: L-1, L-2", "merge_assigned"],
  ["wave 9 merge assigned: (no lanes)", "merge_assigned"],
  ["wave 3 verification retry 1", "verification_retry"],
  ["wave 1 merge recorded: 2 merged, 0 conflicts, 1 failing checks; remote evidence held", "merge_recorded"],
  ["remote incident 56fa5586f1221d15 resolved external_movement", "remote_incident_resolved"],
  ["legacy remote-ref abort recovered with attribution evidence", "legacy_abort_recovered"],
  ["workspace state.json not updated: EACCES", "workspace_not_updated"],
  ["gate run r-7cdc3a64-096b created", "gate_run_created"],
  ["adopted open gate run r-7cdc3a64-096b", "gate_adopted"],
  ["wave 1 gate cycle 1 created (full gate: 1520 changed lines > 150)", "gate_cycle"],
  ["wave 2 gate cycle 2 advanced (full gate: 1388 changed lines > 150)", "gate_cycle"],
  ["wave 8 gate: no review (the wave landed nothing (integration head x unchanged) and no finding awaits a FIXED attestation)", "gate_no_review"],
  ["wave 1 gate recorded: HELD, 2 new task(s)", "gate_recorded"],
  ["wave 8 gate recorded: OPEN without a review (standing verdict of cycle 7)", "gate_recorded"],
  ["task T-11 resolved superseded_by by T-5", "task_resolved"],
  ["task T-2 resolved waived (lane L-3 retired)", "task_resolved"],
  ["gate run close failed: boom", "gate_close_failed"],
  ["run closed: wave_cap", "run_closed"],
  ["plan defect: AC-10's check `npm test` passed on the run's base before any change — it does not test the AC", "plan_defect"],
  // events of the pause, unattended and replan features: a window or a note, they open and claim nothing
  ["run paused: waiting for the design review", "paused"],
  ["run unpaused after 12.5 min (paused since 2026-11-21T10:00:00.000Z: waiting for the design review)", "unpaused"],
  ["unattended authorization set: overnight", "unattended_set"],
  ["unattended authorization cleared", "unattended_set"],
  ["unattended authorization set (create_impl_run resume)", "unattended_set"],
  ["replan signal: T-8 has 2 reviews in a row that found defects (L-16#1 PARTIAL, L-16#2 NOT-FIXED)", "replan_signal"],
  // the reproduction handoff
  ["repro T-1/R-1 stored from L-1 (codex): the late response writes into the store", "repro_note"],
  ["repro T-1/R-1 verified: it fails on abc1234567", "repro_note"],
  ["repro T-1/R-1 rejected: the file already exists at the starting commit", "repro_note"],
  ["repro T-1/R-1 edited in L-1 iteration 2 after it was verified: the next attester is asked", "repro_note"],
  ["repro R-1 passed on the merged head (wave 3)", "repro_note"],
  ["repro R-1 FAILED on the merged head (wave 3)", "repro_note"],
];

test("classifyEvent: every event template impl.mjs writes has a type", () => {
  for (const [what, type] of VOCAB) assert.equal(classifyEvent(what).type, type, what);
  assert.equal(classifyEvent("lane L-17 attested PARTIAL by codex -> returned").status, "returned");
  assert.deepEqual(classifyEvent("wave 1 routed: picked T-1, T-4").tasks, ["T-1", "T-4"]);
  assert.equal(classifyEvent("task T-2 resolved waived (lane L-3 retired)").retired, "L-3");
  assert.equal(classifyEvent("wave 1 gate recorded: HELD, 2 new task(s)").new_tasks, 2);
  assert.equal(classifyEvent("wave 1 merge recorded: 0 merged; remote evidence held").held, true);
  assert.equal(classifyEvent("something no server writes").type, "unknown");
  assert.equal(classifyEvent(42).type, "unknown");
});

test("classifyEvent: no event of the real run is left unclassified", () => {
  for (const [, what] of [...REAL_HEAD, ...REAL_TAIL]) assert.notEqual(classifyEvent(what).type, "unknown", what);
});

// ---------------------------------------------------------------------------------------------------------------
// derivation
// ---------------------------------------------------------------------------------------------------------------
test("single lane: ready, worker and claim times of a PARTIAL then FIXED lane through gate and close", () => {
  const events = [
    ev(0, "implementation run created: 2 tasks, 1 merge checks, 1 verification commands"),
    ev(1, "wave 1 routed: picked T-1"),
    ev(2, "lane L-1 (T-1) iteration 1 assigned"),
    ev(12, "lane L-1 iteration 1 recorded: all checks passed -> attesting"),
    ev(17, "lane L-1 attest assigned to codex on abc1234567"),
    ev(20, "lane L-1 attested PARTIAL by codex -> checking"),
    ev(50, "lane L-1 (T-1) iteration 2 assigned"),
    ev(60, "lane L-1 iteration 2 recorded: all checks passed -> attesting"),
    ev(61, "lane L-1 attest assigned to codex on def7654321"),
    ev(65, "lane L-1 attested FIXED by codex -> done"),
    ev(95, "wave 1 merge assigned: L-1"),
    ev(99, "wave 1 merge recorded: 1 merged, 0 conflicts, 0 failing checks"),
    ev(100, "wave 1 gate cycle 1 created (full gate: 200 changed lines > 150)"),
    ev(130, "wave 1 gate recorded: OPEN"),
    ev(131, "run closed: complete"),
  ];
  const st = run(events);
  const iv = readyIntervals(st);
  assert.deepEqual(brief(iv), [
    ["run_created", "wave_routed", 1, "orchestrator"],
    ["wave_routed", "iteration_assigned", 1, "orchestrator"],
    ["iteration_recorded", "attest_assigned", 5, "orchestrator"],
    ["attested_partial", "iteration_assigned", 30, "orchestrator"],
    ["iteration_recorded", "attest_assigned", 1, "orchestrator"],
    ["wave_settled", "merge_assigned", 30, "orchestrator"],
    ["merge_recorded", "gate_opened", 1, "orchestrator"],
    ["gate_recorded_open", "run_closed", 1, "orchestrator"],
  ]);
  assert.equal(iv[3].lane, "L-1");
  assert.equal(iv[3].ready_at, at(20));
  assert.equal(iv[3].claimed_at, at(50));
  assert.equal(iv[5].wave, 1);
  const s = readySummary(st);
  assert.equal(s.total_wall_minutes, 131);
  assert.equal(s.worker_minutes, 61); // executor 10 + 10, attester 3 + 4, merge 4, gate review 30
  assert.equal(s.ready_minutes.orchestrator, 70);
  assert.equal(s.ready_minutes.decision, 0);
  assert.equal(s.ready_minutes.paused, 0);
  assert.equal(s.other_minutes, 0);
  assert.equal(s.open, null);
  assert.equal(s.longest[0].minutes, 30);
  assert.equal(s.by_kind.attested_partial.count, 1);
  assert.equal(s.by_lane["L-1"].minutes, 1 + 5 + 30 + 1);
  identity(s);
});

test("two concurrent lanes: a lane waiting while its sibling runs is lane-ready, not run-idle", () => {
  const events = [
    ev(0, "implementation run created: 2 tasks, 0 merge checks, 1 verification commands"),
    ev(1, "wave 1 routed: picked T-1, T-2"),
    ev(2, "lane L-1 (T-1) iteration 1 assigned"),
    ev(3, "lane L-2 (T-2) iteration 1 assigned"),
    ev(10, "lane L-1 iteration 1 recorded: all checks passed -> attesting"),
    ev(20, "lane L-1 attest assigned to codex on aaaaaaaaaa"),
    ev(25, "lane L-1 attested FIXED by codex -> done"),
    ev(30, "lane L-2 iteration 1 recorded: all checks passed -> attesting"),
    ev(31, "lane L-2 attest assigned to codex on bbbbbbbbbb"),
    ev(33, "lane L-2 attested FIXED by codex -> done"),
    ev(40, "wave 1 merge assigned: L-1, L-2"),
    ev(44, "wave 1 merge recorded: 2 merged, 0 conflicts, 0 failing checks"),
  ];
  const st = run(events, { lanes: [{ id: "L-1", task_id: "T-1", wave: 1 }, { id: "L-2", task_id: "T-2", wave: 1 }] });
  const iv = readyIntervals(st);
  const l1 = kind(iv, "iteration_recorded").find((r) => r.lane === "L-1");
  assert.equal(l1.minutes, 10);
  assert.equal(l1.idle_minutes, 0); // L-2's executor was running the whole time
  // L-1 done at 25 while L-2 runs: nothing is ready for the wave until L-2 is done too
  assert.equal(kind(iv, "wave_settled").length, 1);
  assert.equal(kind(iv, "wave_settled")[0].ready_at, at(33));
  assert.equal(kind(iv, "wave_settled")[0].claimed_at, at(40));
  const s = readySummary(st);
  assert.equal(s.total_wall_minutes, 44);
  assert.equal(s.worker_minutes, 28 + 2 + 4); // executors 2..30 (overlapping lanes count once), attester L-2 31..33, merge 40..44
  assert.equal(s.ready_minutes.orchestrator, 1 + 1 + 1 + 7); // created, T-1 picked, L-2 attest, merge
  assert.equal(s.by_lane["L-1"].minutes, 10 + 1 + 0); // lane-ready time includes the wait while L-2 ran
  assert.ok(Object.keys(s.by_lane).every((l) => l.startsWith("L-")));
  identity(s);
});

test("a task picked with its lane assigned later waits as lane time only while the run is busy", () => {
  const events = [
    ev(0, "implementation run created: 2 tasks, 0 merge checks, 1 verification commands"),
    ev(1, "wave 1 routed: picked T-1, T-2"),
    ev(2, "lane L-1 (T-1) iteration 1 assigned"),
    ev(6, "lane L-2 (T-2) iteration 1 assigned"),
  ];
  const iv = kind(readyIntervals(run(events)), "wave_routed");
  assert.deepEqual(iv.map((r) => [r.lane, r.minutes, r.idle_minutes]), [["L-1", 1, 1], ["L-2", 5, 0]]);
});

test("a returned lane is claimed by the new lane assigned for its task, and wave readiness waits for that lane", () => {
  const events = [
    ev(0, "implementation run created: 2 tasks, 0 merge checks, 1 verification commands"),
    ev(1, "wave 1 routed: picked T-5, T-12"),
    ev(2, "lane L-1 (T-5) iteration 1 assigned"),
    ev(3, "lane L-2 (T-12) iteration 1 assigned"),
    ev(10, "lane L-2 iteration 1 recorded: all checks passed -> attesting"),
    ev(11, "lane L-2 attest assigned to codex on aaaaaaaaaa"),
    ev(12, "lane L-2 attested FIXED by codex -> done"),
    ev(40, "lane L-1 iteration 1 recorded: all checks passed -> returned"),
    ev(45, "lane L-3 (T-5) iteration 1 assigned"),
    ev(50, "lane L-3 iteration 1 recorded: all checks passed -> attesting"),
    ev(51, "lane L-3 attest assigned to codex on bbbbbbbbbb"),
    ev(52, "lane L-3 attested FIXED by codex -> done"),
    ev(53, "wave 1 merge assigned: L-2, L-3"),
  ];
  const iv = readyIntervals(run(events));
  const ret = kind(iv, "lane_returned");
  assert.equal(ret.length, 1);
  assert.deepEqual([ret[0].lane, ret[0].ready_at, ret[0].claimed_at, ret[0].claim_kind, ret[0].minutes], ["L-1", at(40), at(45), "iteration_assigned", 5]);
  assert.equal(kind(iv, "wave_settled")[0].ready_at, at(52));
  // L-2 finished while L-1 ran (10..40 is worker time): none of it is ready time
  const s = readySummary(run(events));
  identity(s);
});

test("a lane returned with no replacement waits for the merge-only wave merge (the 11 h gap in the real run)", () => {
  const events = [
    ev(0, "wave 9 routed: picked T-8"),
    ev(1, "lane L-17 (T-8) iteration 1 assigned"),
    ev(5, "lane L-17 iteration 1 recorded: all checks passed -> attesting"),
    ev(6, "lane L-17 attest assigned to codex on aaaaaaaaaa"),
    ev(8, "lane L-17 attested PARTIAL by codex -> returned"),
    ev(8 + 672, "wave 9 merge assigned: (no lanes)"),
    ev(8 + 676, "wave 9 merge recorded: 0 merged, 0 conflicts, 0 failing checks"),
  ];
  const s = readySummary(run(events));
  assert.equal(s.longest[0].ready_kind, "lane_returned");
  assert.equal(s.longest[0].claim_kind, "merge_assigned");
  assert.equal(s.longest[0].minutes, 672);
  assert.equal(s.longest[0].lane, "L-17");
  assert.equal(s.ready_minutes.orchestrator >= 672, true);
  identity(s);
});

test("stale assignments: a second merge assigned with no record in between is its own kind of ready time", () => {
  const events = [
    ev(0, "wave 1 routed: merge-only"),
    ev(1, "wave 1 merge assigned: (no lanes)"),
    ev(3, "wave 1 merge assigned: (no lanes)"),
    ev(180, "wave 1 merge assigned: (no lanes)"),
    ev(184, "wave 1 merge recorded: 0 merged, 0 conflicts, 0 failing checks"),
  ];
  const st = run(events);
  const iv = readyIntervals(st);
  const stale = iv.filter((r) => r.stale);
  assert.deepEqual(stale.map((r) => [r.ready_kind, r.claim_kind, r.minutes, r.waiting_on]), [
    ["merge_unrecorded", "reassigned", 2, "orchestrator"],
    ["merge_unrecorded", "reassigned", 177, "orchestrator"],
  ]);
  const s = readySummary(st);
  assert.equal(s.longest[0].ready_kind, "merge_unrecorded");
  assert.equal(s.worker_minutes, 4); // only the assignment that was recorded counts as worker time
  identity(s);
});

test("an executor re-assigned without a record and an attester abandoned for a new iteration are stale too", () => {
  const events = [
    ev(0, "wave 1 routed: picked T-1"),
    ev(1, "lane L-1 (T-1) iteration 1 assigned"),
    ev(31, "lane L-1 (T-1) iteration 1 assigned"),
    ev(35, "lane L-1 iteration 1 recorded: all checks passed -> attesting"),
    ev(36, "lane L-1 attest assigned to codex on aaaaaaaaaa"),
    ev(90, "lane L-1 (T-1) iteration 2 assigned"),
  ];
  const iv = readyIntervals(run(events)).filter((r) => r.stale);
  assert.deepEqual(brief(iv), [
    ["iteration_unrecorded", "reassigned", 30, "orchestrator"],
    ["attest_unrecorded", "iteration_assigned", 54, "orchestrator"],
  ]);
});

test("attestation not recorded, then re-attest; a reset lane waits to be re-dispatched; reset while checking returns the lane", () => {
  const events = [
    ev(0, "wave 1 routed: picked T-1"),
    ev(1, "lane L-1 (T-1) iteration 1 assigned"),
    ev(5, "lane L-1 iteration 1 recorded: all checks passed -> attesting"),
    ev(6, "lane L-1 attest assigned to codex on aaaaaaaaaa"),
    ev(8, "lane L-1 attestation not recorded: flag(s) F-1 unanswered — re-attest"),
    ev(13, "lane L-1 attest assigned to codex on aaaaaaaaaa"),
    ev(14, "lane L-1 attested PARTIAL by codex -> checking"),
    ev(15, "lane L-1 (T-1) iteration 2 assigned"),
    ev(25, "lane L-1 reset (iteration 2, 1 process group(s) killed)"),
    ev(40, "lane L-1 (T-1) iteration 2 assigned"),
    ev(41, "lane L-1 iteration 2 recorded: 1 failing -> checking"),
    ev(60, "lane L-1 reset while checking: lane and task T-1 returned to routing"),
    ev(70, "wave 1 merge assigned: (no lanes)"),
  ];
  const iv = readyIntervals(run(events));
  assert.deepEqual(brief(kind(iv, "attest_flags_unanswered")), [["attest_flags_unanswered", "attest_assigned", 5, "orchestrator"]]);
  assert.deepEqual(brief(kind(iv, "lane_interrupted")), [["lane_interrupted", "iteration_assigned", 15, "orchestrator"]]);
  // the reset ended the executor at 25: 15..25 is worker time, 25..40 ready time
  assert.deepEqual(brief(kind(iv, "iteration_failing")), [["iteration_failing", "lane_reset_returned", 19, "orchestrator"]]);
  assert.deepEqual(brief(kind(iv, "lane_returned")), [["lane_returned", "merge_assigned", 10, "orchestrator"]]);
  identity(readySummary(run(events)));
});

test("a run from the red-first phase (before 1.15.0): red executor, red review and the first green iteration are worker and ready time", () => {
  const events = [
    ev(0, "wave 1 routed: picked T-1"),
    ev(1, "lane L-1 (T-1) red iteration 1 (run 1) assigned"),
    ev(5, "lane L-1 red iteration 1 (run 1) recorded: valid red -> attesting"),
    ev(7, "lane L-1 red review assigned to codex on aaaaaaaaaa"),
    ev(9, "lane L-1 red review OK by codex -> green phase, checking"),
    ev(20, "lane L-1 (T-1) iteration 1 assigned"),
    ev(30, "lane L-1 iteration 1 recorded: all checks passed -> attesting"),
    ev(31, "lane L-1 attest assigned to codex on bbbbbbbbbb"),
    ev(33, "lane L-1 attested FIXED by codex -> done"),
  ];
  const st = run(events);
  assert.deepEqual(brief(readyIntervals(st)), [
    ["wave_routed", "iteration_assigned", 1, "orchestrator"],
    ["iteration_recorded", "attest_assigned", 2, "orchestrator"],
    ["attested_red_ok", "iteration_assigned", 11, "orchestrator"],
    ["iteration_recorded", "attest_assigned", 1, "orchestrator"],
    ["wave_settled", "run_closed", 0, "orchestrator"],
  ]);
  const s = readySummary(st);
  assert.equal(s.worker_minutes, 4 + 2 + 10 + 2);
  assert.equal(s.unclassified.count, 0);
  identity(s);
});

test("a plan defect logged a millisecond before the iteration is recorded opens and claims nothing", () => {
  const events = [
    { ts: "2026-11-20T10:00:00.000Z", cycle: 1, what: "wave 1 routed: picked T-1" },
    { ts: "2026-11-20T10:00:01.000Z", cycle: 1, what: "lane L-1 (T-1) iteration 1 assigned" },
    { ts: "2026-11-20T10:33:00.100Z", cycle: 1, what: "plan defect: AC-10's check `npm test` passed on the run's base before any change — it does not test the AC" },
    { ts: "2026-11-20T10:33:00.101Z", cycle: 1, what: "lane L-1 iteration 1 recorded: all checks passed -> attesting" },
    { ts: "2026-11-20T10:33:02.000Z", cycle: 1, what: "lane L-1 attest assigned to codex on aaaaaaaaaa" },
  ];
  const st = run(events);
  const iv = readyIntervals(st);
  assert.equal(iv.some((r) => /plan/.test(r.ready_kind) || /plan/.test(r.claim_kind ?? "")), false);
  const rec = kind(iv, "iteration_recorded")[0];
  assert.equal(rec.ready_at, "2026-11-20T10:33:00.101Z");
  const s = readySummary(st);
  near(s.worker_minutes, 33 - 1 / 60, 0.02);
  assert.equal(s.unclassified.count, 0);
});

test("a gate with no review: merge recorded, no review, gate recorded, close", () => {
  const events = [
    ev(0, "wave 1 routed: merge-only"),
    ev(1, "wave 1 merge assigned: (no lanes)"),
    ev(5, "wave 1 merge recorded: 0 merged, 0 conflicts, 0 failing checks"),
    ev(6, "wave 1 gate: no review (the wave landed nothing (integration head abc unchanged) and no finding awaits a FIXED attestation)"),
    ev(9, "wave 1 gate recorded: OPEN without a review (standing verdict of cycle 7)"),
    ev(10, "run closed: complete"),
  ];
  const iv = readyIntervals(run(events));
  assert.deepEqual(brief(iv), [
    ["merge_only_routed", "merge_assigned", 1, "orchestrator"],
    ["merge_recorded", "gate_no_review", 1, "orchestrator"],
    ["gate_no_review", "gate_recorded", 3, "orchestrator"],
    ["gate_recorded_open", "run_closed", 1, "orchestrator"],
  ]);
});

// ---------------------------------------------------------------------------------------------------------------
// decision and pause
// ---------------------------------------------------------------------------------------------------------------
test("decision: a remote hold lasts through the consecutive incidents resolved, then the orchestrator is next", () => {
  const events = [
    ev(0, "wave 1 routed: merge-only"),
    ev(1, "wave 1 merge assigned: (no lanes)"),
    ev(50, "wave 1 merge recorded: 2 merged, 0 conflicts, 1 failing checks; remote evidence held"),
    ev(52, "remote incident aaa111 resolved external_movement"),
    ev(53, "remote incident bbb222 resolved external_movement"),
    ev(54, "remote incident ccc333 resolved external_movement"),
    ev(56, "wave 1 verification retry 1"),
    ev(56.01, "wave 1 merge assigned: (no lanes)"),
  ];
  const st = run(events);
  const iv = readyIntervals(st);
  assert.deepEqual(brief(kind(iv, "remote_hold")), [["remote_hold", "remote_hold_resolved", 4, "decision"]]);
  assert.deepEqual(brief(kind(iv, "remote_hold_resolved")), [["remote_hold_resolved", "verification_retry", 2, "orchestrator"]]);
  const s = readySummary(st);
  assert.equal(s.ready_minutes.decision, 4);
  identity(s);
});

test("decision: route_wave with nothing ready waits for the operator, whose task resolution hands it back", () => {
  const events = [
    ev(0, "wave 1 routed: merge-only"),
    ev(1, "wave 1 merge assigned: (no lanes)"),
    ev(3, "wave 1 merge recorded: 0 merged, 0 conflicts, 0 failing checks"),
    ev(4, "wave 1 gate: no review (the wave landed nothing)"),
    ev(5, "wave 1 gate recorded: OPEN without a review (standing verdict of cycle 1)"),
    ev(7, "route_wave: nothing ready, no wave opened (blocked: T-3 on T-1)"),
    ev(90, "task T-3 resolved waived"),
    ev(92, "wave 2 routed: picked T-4"),
  ];
  const st = run(events);
  const iv = readyIntervals(st);
  assert.deepEqual(brief(kind(iv, "route_blocked")), [
    ["route_blocked", "task_resolved", 83, "decision"],
    ["route_blocked", "wave_routed", 2, "orchestrator"],
  ]);
  const s = readySummary(st);
  assert.equal(s.ready_minutes.decision, 83);
  identity(s);
});

test("decision: a HELD gate with no new task waits for a decision unless the next route_wave picks tasks", () => {
  const held = (next) => run([
    ev(0, "wave 1 merge recorded: 1 merged, 0 conflicts, 0 failing checks"),
    ev(1, "wave 1 gate cycle 1 created (full gate: 200 changed lines > 150)"),
    ev(10, "wave 1 gate recorded: HELD"),
    ev(70, next),
  ]);
  const closed = readyIntervals(held("run closed: aborted (held gate)")).find((r) => r.ready_kind === "gate_recorded_held");
  assert.deepEqual([closed.waiting_on, closed.minutes], ["decision", 60]);
  const routed = readyIntervals(held("wave 2 routed: picked T-2")).find((r) => r.ready_kind === "gate_recorded_held");
  assert.deepEqual([routed.waiting_on, routed.minutes], ["orchestrator", 60]);
  // HELD with new tasks has work to route
  const withTasks = run([ev(0, "wave 1 gate cycle 1 created (full)"), ev(10, "wave 1 gate recorded: HELD, 2 new task(s)"), ev(70, "run closed: aborted")]);
  assert.equal(readyIntervals(withTasks).find((r) => r.ready_kind === "gate_recorded_held").waiting_on, "orchestrator");
});

test("pause: an interval that overlaps a recorded pause is split into before, paused and after", () => {
  const events = [
    ev(0, "wave 1 routed: picked T-1"),
    ev(1, "lane L-1 (T-1) iteration 1 assigned"),
    ev(10, "lane L-1 iteration 1 recorded: all checks passed -> returned"),
    ev(110, "wave 1 merge assigned: (no lanes)"),
    ev(114, "wave 1 merge recorded: 0 merged, 0 conflicts, 0 failing checks"),
  ];
  const st = run(events, { pauses: [{ since: at(30), until: at(60), reason: "operator away" }] });
  const iv = kind(readyIntervals(st), "lane_returned");
  assert.deepEqual(iv.map((r) => [r.waiting_on, r.minutes, r.ready_at, r.claim_kind]), [
    ["orchestrator", 20, at(10), "pause_boundary"],
    ["paused", 30, at(30), "pause_boundary"],
    ["orchestrator", 50, at(60), "merge_assigned"],
  ]);
  assert.ok(iv.every((r) => r.split === true));
  const s = readySummary(st);
  assert.equal(s.ready_minutes.paused, 30);
  assert.equal(s.ready_minutes.orchestrator, 1 + 20 + 50 + 0); // routed->assigned 1, before and after the pause
  identity(s);
  // a pause outside every interval changes nothing
  assert.equal(readySummary(run(events, { pauses: [{ since: at(200), until: at(210), reason: "later" }] })).ready_minutes.paused, 0);
});

test("pause: the open state.pause of an open run counts up to now, and overlapping pauses are one", () => {
  const events = [
    ev(0, "wave 1 routed: picked T-1"),
    ev(1, "lane L-1 (T-1) iteration 1 assigned"),
    ev(10, "lane L-1 iteration 1 recorded: all checks passed -> attesting"),
  ];
  const st = run(events, {
    status: "open",
    pause: { since: at(30), reason: "waiting for the vendor", by: "operator" },
    pauses: [{ since: at(20), until: at(40), reason: "earlier" }, { since: at(35), until: at(45), reason: "overlaps" }],
  });
  const s = readySummary(st, { now: at(70) });
  assert.equal(s.total_wall_minutes, 70);
  assert.equal(s.ready_minutes.paused, 50); // 20..70
  assert.equal(s.open.waiting_on, "paused");
  identity(s);
});

// ---------------------------------------------------------------------------------------------------------------
// explicit records
// ---------------------------------------------------------------------------------------------------------------
const gapEvents = () => [
  ev(0, "wave 1 routed: picked T-1"),
  ev(1, "lane L-1 (T-1) iteration 1 assigned"),
  ev(10, "lane L-1 iteration 1 recorded: all checks passed -> returned"),
  ev(110, "wave 1 merge assigned: (no lanes)"),
  ev(114, "wave 1 merge recorded: 0 merged, 0 conflicts, 0 failing checks"),
];

test("explicit ready_log is preferred over derivation", () => {
  const st = run(gapEvents(), {
    ready_log: [
      { action: "route", ready_at: at(0), claimed_at: at(1), waiting_on: "orchestrator" },
      { action: "lane_returned", lane: "L-1", wave: 1, ready_at: at(10), claimed_at: at(40), waiting_on: "decision" },
    ],
  });
  const iv = readyIntervals(st);
  assert.deepEqual(iv.map((r) => [r.ready_kind, r.minutes, r.waiting_on, r.source]), [
    ["route", 1, "orchestrator", "explicit"],
    ["lane_returned", 30, "decision", "explicit"],
  ]);
  assert.equal(iv[1].lane, "L-1");
  assert.equal(iv[1].wave, 1);
  const s = readySummary(st);
  assert.equal(s.source, "explicit");
  assert.equal(s.ready_minutes.decision, 30); // not the 100 minutes the events alone would give
  assert.equal(s.ready_minutes.orchestrator, 1);
  assert.equal(s.longest[0].minutes, 30);
  // worker time still comes from the events; the stretch no row covers is "other"
  assert.equal(s.worker_minutes, 9 + 4);
  assert.equal(s.other_minutes, 70); // 40..110: no row and no worker covers it
  identity(s);
});

test("a log that starts mid-run keeps the derived intervals before its first row (mixed)", () => {
  const st = run(gapEvents(), { ready_log: [{ action: "merge", wave: 1, ready_at: at(110), claimed_at: at(111), waiting_on: "orchestrator" }] });
  const s = readySummary(st);
  assert.equal(s.source, "mixed");
  const iv = readyIntervals(st);
  assert.ok(iv.some((r) => r.source === "derived" && r.ready_kind === "lane_returned"));
  assert.ok(iv.some((r) => r.source === "explicit" && r.ready_kind === "merge"));
  assert.equal(iv.some((r) => r.source === "derived" && r.ready_at >= at(110)), false);
});

test("explicit rows: unknown waiting_on reads as orchestrator; an unclaimed row of a closed run ends at the close", () => {
  const st = run(gapEvents(), {
    closed_at: at(120),
    ready_log: [{ action: "route", ready_at: at(0), claimed_at: at(1), waiting_on: "bogus" }, { action: "close", ready_at: at(114), waiting_on: "orchestrator" }],
  });
  const iv = readyIntervals(st);
  assert.equal(iv[0].waiting_on, "orchestrator");
  assert.deepEqual([iv[1].claimed_at, iv[1].claim_kind, iv[1].minutes], [at(120), "run_closed", 6]);
  assert.equal(iv[1].open, undefined);
});

test("open run with a currently ready action: open names it, since when, and whether the run is idle", () => {
  const events = [
    ev(0, "wave 1 routed: picked T-1"),
    ev(1, "lane L-1 (T-1) iteration 1 assigned"),
    ev(10, "lane L-1 iteration 1 recorded: all checks passed -> attesting"),
  ];
  const st = run(events, { status: "open" });
  const s = readySummary(st, { now: at(70) });
  assert.deepEqual(s.open, { ready_kind: "iteration_recorded", lane: "L-1", wave: 1, since: at(10), minutes: 60, waiting_on: "orchestrator", idle: true, also_open: 0 });
  assert.equal(s.total_wall_minutes, 70);
  assert.equal(s.worker_minutes, 9);
  assert.equal(s.ready_minutes.orchestrator, 1 + 60);
  assert.equal(readyIntervals(st, { now: at(70) }).at(-1).open, true);
  assert.equal(readyIntervals(st, { now: at(70) }).at(-1).claimed_at, null);
  identity(s);
  // now as a number or a Date gives the same answer
  assert.deepEqual(readySummary(st, { now: T0 + 70 * MIN }).open, s.open);
  assert.deepEqual(readySummary(st, { now: new Date(T0 + 70 * MIN) }).open, s.open);
  // without now the run ends at its last event
  assert.equal(readySummary(st).total_wall_minutes, 10);
  // the same events on a closed run have no open action
  assert.equal(readySummary(run(events)).open, null);
});

test("open run with a worker running has no idle action and lists the worker", () => {
  const events = [ev(0, "wave 1 routed: picked T-1"), ev(1, "lane L-1 (T-1) iteration 1 assigned")];
  const s = readySummary(run(events, { status: "open" }), { now: at(40) });
  assert.equal(s.open, null);
  assert.deepEqual(s.running, [{ kind: "executor", lane: "L-1", wave: 1, since: at(1) }]);
  assert.equal(s.worker_minutes, 39);
  identity(s);
});

test("open run: a ready lane while a sibling runs is open but not idle", () => {
  const events = [
    ev(0, "wave 1 routed: picked T-1, T-2"),
    ev(1, "lane L-1 (T-1) iteration 1 assigned"),
    ev(1.001, "lane L-2 (T-2) iteration 1 assigned"),
    ev(10, "lane L-1 iteration 1 recorded: all checks passed -> attesting"),
  ];
  const s = readySummary(run(events, { status: "open" }), { now: at(30) });
  assert.equal(s.open.lane, "L-1");
  assert.equal(s.open.idle, false);
  assert.equal(s.ready_minutes.orchestrator < 1.1, true);
});

// ---------------------------------------------------------------------------------------------------------------
// mark helpers
// ---------------------------------------------------------------------------------------------------------------
test("markReady and markClaimed are idempotent", () => {
  const st = {};
  const a = markReady(st, { action: "assign_attest", lane: "L-1", wave: 1, waiting_on: "orchestrator" }, at(5));
  const b = markReady(st, { action: "assign_attest", lane: "L-1", wave: 1, waiting_on: "orchestrator" }, at(9));
  assert.equal(a, b);
  assert.equal(st.ready_log.length, 1);
  assert.equal(st.ready_log[0].ready_at, at(5)); // the retry did not move it
  assert.equal(markReady(st, { action: "assign_attest", lane: "L-2", wave: 1 }, at(6)) !== a, true); // another lane is another row
  const c = markClaimed(st, { action: "assign_attest", lane: "L-1", wave: 1 }, at(8));
  assert.equal(c, a);
  assert.equal(c.claimed_at, at(8));
  assert.equal(markClaimed(st, { action: "assign_attest", lane: "L-1", wave: 1 }, at(20)), null);
  assert.equal(st.ready_log[0].claimed_at, at(8)); // the second claim did not move it
  assert.equal(markClaimed(st, { action: "never_ready" }, at(8)), null);
  // ready again after a claim opens a new row
  markReady(st, { action: "assign_attest", lane: "L-1", wave: 1 }, at(30));
  assert.equal(st.ready_log.filter((r) => r.lane === "L-1").length, 2);
  // a claim before the row was ready is clamped
  const d = markClaimed(st, { action: "assign_attest", lane: "L-1", wave: 1, claim: "assign_lane_attest" }, at(1));
  assert.equal(d.claimed_at, at(30));
  assert.equal(d.claim, "assign_lane_attest");
  // the rows read back as intervals
  const iv = readyIntervals({ kind: "implement", status: "closed", ready_log: st.ready_log, closed_at: at(60) });
  assert.deepEqual(iv.map((r) => [r.ready_kind, r.lane, r.minutes, r.claim_kind]), [
    ["assign_attest", "L-1", 3, "claimed"],
    ["assign_attest", "L-2", 54, "run_closed"],
    ["assign_attest", "L-1", 0, "assign_lane_attest"],
  ]);
});

test("markReady: a row open under another waiting_on is closed (reclassified) and a new one opens", () => {
  const st = {};
  markReady(st, { action: "merge", wave: 2, waiting_on: "orchestrator" }, at(0));
  const r = markReady(st, { action: "merge", wave: 2, waiting_on: "decision" }, at(10));
  assert.equal(st.ready_log.length, 2);
  assert.deepEqual([st.ready_log[0].claimed_at, st.ready_log[0].claim], [at(10), "reclassified"]);
  assert.equal(r.waiting_on, "decision");
  assert.equal(markReady(st, { action: "merge", wave: 2, waiting_on: "decision" }, at(11)), r);
  const s = readySummary({ kind: "implement", status: "closed", ready_log: st.ready_log, closed_at: at(40) });
  assert.deepEqual([s.ready_minutes.orchestrator, s.ready_minutes.decision], [10, 30]);
});

test("markReady rejects what it cannot record: no action, an unknown waiting_on, no time", () => {
  assert.throws(() => markReady({}, { waiting_on: "orchestrator" }, at(0)), TypeError);
  assert.throws(() => markReady({}, { action: "x", waiting_on: "somebody" }, at(0)), TypeError);
  assert.throws(() => markReady({}, { action: "x" }, undefined), TypeError);
  assert.throws(() => markReady({}, { action: "x" }, "not a time"), TypeError);
  assert.throws(() => markClaimed({}, { action: "x" }), TypeError);
  assert.deepEqual(markReady({}, { action: "x" }, T0).waiting_on, "orchestrator");
});

test("the ready_log is capped: oldest claimed rows go first, open rows stay, the drop is counted", () => {
  const st = {};
  markReady(st, { action: "hold_a", wave: 1, waiting_on: "decision" }, at(0));
  markReady(st, { action: "hold_b", wave: 1 }, at(0));
  const total = READY_LOG_CAP + 100;
  for (let i = 0; i < total; i++) {
    markReady(st, { action: "step", lane: `L-${i}`, wave: 1 }, at(1 + i));
    markClaimed(st, { action: "step", lane: `L-${i}`, wave: 1 }, at(1 + i));
  }
  assert.equal(st.ready_log.length, READY_LOG_CAP);
  assert.equal(st.ready_log_dropped, total + 2 - READY_LOG_CAP);
  assert.deepEqual(st.ready_log.slice(0, 2).map((r) => r.action), ["hold_a", "hold_b"]);
  assert.ok(st.ready_log.slice(2).every((r) => r.claimed_at));
  assert.equal(st.ready_log.at(-1).lane, `L-${total - 1}`);
  assert.equal(readySummary({ kind: "implement", status: "closed", ready_log: st.ready_log, ready_log_dropped: st.ready_log_dropped, closed_at: at(2000) }).ready_log_dropped, st.ready_log_dropped);
  // a log that is all open rows is never cut
  const open = {};
  for (let i = 0; i < READY_LOG_CAP + 5; i++) markReady(open, { action: "x", lane: `L-${i}` }, at(i));
  assert.equal(open.ready_log.length, READY_LOG_CAP + 5);
  assert.equal(open.ready_log_dropped, undefined);
});

test("setPause and clearPause are idempotent and cap the history", () => {
  const st = {};
  const p = setPause(st, "vendor outage", "operator", at(10));
  assert.deepEqual(st.pause, { since: at(10), reason: "vendor outage", by: "operator" });
  assert.equal(setPause(st, "another reason", "someone", at(20)), p);
  assert.equal(st.pause.since, at(10)); // pausing a paused run changes nothing
  assert.equal(st.pause.reason, "vendor outage");
  const w = clearPause(st, at(40));
  assert.deepEqual(w, { since: at(10), until: at(40), reason: "vendor outage", by: "operator" });
  assert.equal(st.pause, null);
  assert.deepEqual(st.pauses, [w]);
  assert.equal(clearPause(st, at(50)), null);
  assert.equal(st.pauses.length, 1);
  for (let i = 0; i < PAUSES_CAP + 5; i++) {
    setPause(st, `p${i}`, "operator", at(100 + 2 * i));
    clearPause(st, at(101 + 2 * i));
  }
  assert.equal(st.pauses.length, PAUSES_CAP);
  assert.equal(st.pauses_dropped, 6);
  assert.equal(st.pauses.at(-1).reason, `p${PAUSES_CAP + 4}`);
  assert.throws(() => setPause({}, "r", "b"), TypeError);
});

test("pauses written by the helpers feed the summary", () => {
  const events = gapEvents();
  const st = run(events);
  setPause(st, "operator away", "operator", at(30));
  clearPause(st, at(60));
  const s = readySummary(st);
  assert.equal(s.ready_minutes.paused, 30);
  identity(s);
});

// ---------------------------------------------------------------------------------------------------------------
// legacy and degenerate states
// ---------------------------------------------------------------------------------------------------------------
test("empty, legacy and malformed states do not throw and report nothing", () => {
  const states = [undefined, null, {}, [], "text", 7, { events: null }, { events: [] }, { events: "x" }, { events: [null, 5, {}, { what: 5 }, { ts: "nope", what: "wave 1 routed: picked T-1" }, { ts: at(0) }] }, { ready_log: "x", pauses: 7, pause: "p" }, { ready_log: [null, {}, { action: 5 }] }];
  for (const st of states) {
    assert.deepEqual(readyIntervals(st), [], JSON.stringify(st));
    const s = readySummary(st);
    assert.equal(s.total_wall_minutes, 0);
    assert.equal(s.worker_minutes, 0);
    assert.deepEqual(s.ready_minutes, { orchestrator: 0, paused: 0, decision: 0 });
    assert.equal(s.open, null);
    assert.deepEqual(s.longest, []);
    assert.deepEqual(s.by_kind, {});
  }
  // a review run (or anything not an implement run) has no ready time
  assert.deepEqual(readyIntervals({ kind: "review", events: [ev(0, "wave 1 routed: picked T-1"), ev(5, "lane L-1 (T-1) iteration 1 assigned")] }), []);
  assert.equal(readySummary({ events: [ev(0, "wave 1 routed: picked T-1")] }).total_wall_minutes, 0);
});

test("events that go backwards in time are read as simultaneous, unknown events are counted and ignored", () => {
  const events = [
    ev(10, "wave 1 routed: picked T-1"),
    ev(5, "lane L-1 (T-1) iteration 1 assigned"),
    ev(20, "something a later server writes"),
    ev(30, "lane L-1 iteration 1 recorded: all checks passed -> attesting"),
  ];
  const s = readySummary(run(events));
  assert.equal(s.total_wall_minutes, 20);
  assert.equal(s.worker_minutes, 20);
  assert.deepEqual(s.unclassified, { count: 1, samples: ["something a later server writes"] });
  identity(s);
});

test("a state with events but no kind, status or lanes is read as a closed implement run", () => {
  const st = { events: [ev(0, "wave 1 routed: picked T-1"), ev(1, "lane L-1 (T-1) iteration 1 assigned"), ev(4, "lane L-1 iteration 1 recorded: all checks passed -> returned"), ev(9, "run closed: aborted")] };
  const s = readySummary(st);
  assert.equal(s.total_wall_minutes, 9);
  assert.equal(s.worker_minutes, 3);
  assert.equal(s.open, null);
  identity(s);
});

test("a run closed after its last event ends at closed_at", () => {
  const st = run([ev(0, "wave 1 routed: picked T-1"), ev(1, "lane L-1 (T-1) iteration 1 assigned"), ev(4, "lane L-1 iteration 1 recorded: all checks passed -> returned")], { closed_at: at(20) });
  const s = readySummary(st);
  assert.equal(s.total_wall_minutes, 20);
  assert.equal(s.ready_minutes.orchestrator, 1 + 16);
  const last = readyIntervals(st).at(-1);
  assert.deepEqual([last.ready_kind, last.claim_kind, last.minutes], ["lane_returned", "run_closed", 16]);
  assert.equal(last.claimed_at, at(20)); // a closed run has no open interval
  assert.equal(last.open, undefined);
});

test("analyzeReady exposes the worker spans and the clock the summary used", () => {
  const a = analyzeReady(run([ev(0, "wave 1 routed: picked T-1"), ev(1, "lane L-1 (T-1) iteration 1 assigned"), ev(4, "lane L-1 iteration 1 recorded: all checks passed -> returned")]));
  assert.deepEqual(a.spans.map((s) => [s.kind, s.lane, (s.end - s.start) / MIN]), [["executor", "L-1", 3]]);
  assert.equal(a.start, T0);
  assert.equal(a.end, T0 + 4 * MIN);
});

// ---------------------------------------------------------------------------------------------------------------
// the real run
// ---------------------------------------------------------------------------------------------------------------
test("real events, start of a real build: the stale merge assignment, the remote hold and the 162 min wait", () => {
  const st = run(real(REAL_HEAD));
  const iv = readyIntervals(st);
  assert.deepEqual(iv.filter((r) => r.stale).map((r) => [r.ready_kind, r.wave, r.minutes]), [["merge_unrecorded", 1, 2.32], ["merge_unrecorded", 1, 172.5]]);
  const l3 = iv.find((r) => r.ready_kind === "attested_partial" && r.lane === "L-3" && r.minutes > 100);
  assert.deepEqual([l3.minutes, l3.claim_kind, l3.wave], [162.21, "iteration_assigned", 2]);
  const hold = iv.find((r) => r.ready_kind === "remote_hold");
  assert.deepEqual([hold.waiting_on, hold.claim_kind, hold.minutes], ["decision", "remote_hold_resolved", 0.8]);
  const s = readySummary(st);
  assert.deepEqual(s.longest.slice(0, 2).map((r) => [r.ready_kind, r.minutes]), [["merge_unrecorded", 172.5], ["attested_partial", 162.21]]);
  assert.equal(s.ready_minutes.decision, 0.8);
  assert.equal(s.unclassified.count, 0);
  assert.equal(s.other_minutes, 0);
  // the second and third lane of wave 1 ran together: the lane-ready minutes of L-1 are not idle time
  assert.ok(s.by_lane["L-1"].minutes > s.by_lane["L-1"].idle_minutes);
  identity(s);
});

test("real events, wave 9 onward: the lane returned at 08:50:21 waited 671.5 min for the next action", () => {
  const st = run(real(REAL_TAIL));
  const s = readySummary(st);
  const top = s.longest[0];
  assert.deepEqual([top.ready_kind, top.lane, top.wave, top.claim_kind, top.minutes, top.waiting_on], ["lane_returned", "L-17", 9, "merge_assigned", 671.54, "orchestrator"]);
  assert.equal(top.ready_at, "2026-11-21T08:50:21.030Z");
  assert.equal(top.claimed_at, "2026-11-21T20:01:53.183Z");
  assert.equal(s.unclassified.count, 0);
  assert.equal(s.other_minutes, 0);
  assert.ok(s.ready_minutes.orchestrator > 671.5);
  identity(s);
});

// ---------------------------------------------------------------------------------------------------------------
// recordEvent: the explicit log the server keeps, one event at a time
// ---------------------------------------------------------------------------------------------------------------
const isResolved = (e) => /^remote incident \S+ resolved /.test(e?.what ?? "");
const flat = (iv) => iv.map((r) => [r.ready_kind, r.claim_kind, r.lane ?? null, r.wave ?? null, r.ready_at, r.claimed_at, r.waiting_on, r.minutes, r.idle_minutes, !!r.stale]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
// `cut` events are already in the state (a run an older server started), the rest are pushed and recorded one by one;
// the remote incidents the server would hold open at each event are what `more()` reads
const replay = (events, { cut = 0, extra = {} } = {}) => {
  const st = { kind: "implement", status: "open", created_at: events[0]?.ts, lanes: [], ...extra, events: events.slice(0, cut) };
  for (let i = cut; i < events.length; i++) {
    st.events.push(events[i]);
    let more = 0;
    for (let j = i + 1; isResolved(events[j]); j++) more++;
    st.remote_incidents = Array.from({ length: more }, () => ({}));
    recordEvent(st, events[i].what, events[i].ts);
  }
  delete st.remote_incidents;
  return st;
};
const withoutLog = (st) => { const d = { ...st }; delete d.ready_log; delete d.ready_ctx; return d; };

for (const [name, rows] of [["start of a real build", REAL_HEAD], ["wave 9 onward of a real build", REAL_TAIL]]) {
  test(`recordEvent: the log written event by event gives the intervals the batch derivation gives (${name})`, () => {
    const events = real(rows);
    const now = new Date(Date.parse(events.at(-1).ts) + 3600000);
    const st = replay(events);
    assert.equal(readySummary(st, { now }).source, "explicit");
    assert.deepEqual(flat(readyIntervals(st, { now })), flat(readyIntervals(withoutLog(st), { now })));
    const a = readySummary(st, { now });
    const b = readySummary(withoutLog(st), { now });
    for (const k of ["total_wall_minutes", "worker_minutes", "ready_minutes", "other_minutes"]) assert.deepEqual(a[k], b[k], k);
    assert.ok(st.ready_log.length > 20 && st.ready_log.length <= READY_LOG_CAP);
    assert.ok(st.ready_ctx.workers && typeof st.ready_ctx.counts === "object");
  });
}

test("recordEvent: a run that has events and no log is adopted at the first event, wherever it stands", () => {
  const events = real(REAL_HEAD);
  const now = new Date(Date.parse(events.at(-1).ts) + 3600000);
  const want = flat(readyIntervals(run(events, { status: "open" }), { now }));
  for (const cut of [1, 7, 16, 30, 44, events.length - 1]) {
    const st = replay(events, { cut });
    assert.ok(Array.isArray(st.ready_log), `cut ${cut}`);
    assert.deepEqual(flat(readyIntervals(st, { now })), want, `adopted after ${cut} events`);
  }
});

test("recordEvent: an unknown event and an informational one write nothing; the ready_ctx is kept for the next event", () => {
  const events = [ev(0, "implementation run created: 1 tasks, 0 merge checks, 1 verification commands"), ev(1, "wave 1 routed: picked T-1")];
  const st = replay(events);
  const before = JSON.stringify(st.ready_log);
  st.events.push(ev(2, "something no server writes"));
  assert.equal(recordEvent(st, "something no server writes", at(2)), null);
  assert.equal(JSON.stringify(st.ready_log), before);
  for (const what of ["resumed by create_impl_run", "repro T-1/R-1 verified: it fails on abc1234567", "run paused: x", "run unpaused after 1 min (paused since y)", "unattended authorization set", "replan signal: T-1 has 2 reviews in a row that found defects (L-1#1 PARTIAL, L-1#2 PARTIAL)", "plan defect: AC-1's check `x` passed on the run's base before any change — it does not test the AC"]) {
    st.events.push(ev(3, what));
    assert.equal(recordEvent(st, what, at(3)), classifyEvent(what).type);
    assert.equal(JSON.stringify(st.ready_log), before, what);
  }
  assert.throws(() => recordEvent(st, "wave 2 routed: picked T-2"), /now must be a valid time/);
  // the event that follows still finds what the first two opened
  st.events.push(ev(5, "lane L-1 (T-1) iteration 1 assigned"));
  recordEvent(st, "lane L-1 (T-1) iteration 1 assigned", at(5));
  const picked = st.ready_log.find((r) => r.action === "wave_routed");
  assert.deepEqual([picked.task, picked.lane, picked.claim, picked.claimed_at], ["T-1", "L-1", "iteration_assigned", at(5)]);
});

test("recordEvent: the log stays bounded and an open row is never dropped", () => {
  const st = { kind: "implement", status: "open", created_at: at(0), lanes: [], events: [] };
  const push = (min, what) => { st.events.push(ev(min, what)); recordEvent(st, what, at(min)); };
  push(0, "implementation run created: 1 tasks, 0 merge checks, 1 verification commands");
  for (let k = 1; k <= READY_LOG_CAP + 100; k++) {
    push(k * 2 - 1, `wave ${k} routed: merge-only`);
    push(k * 2, `wave ${k} merge assigned: (no lanes)`);
  }
  push(READY_LOG_CAP * 2 + 400, `wave ${READY_LOG_CAP + 100} merge recorded: 0 merged, 0 conflicts, 0 failing checks`);
  assert.ok(st.ready_log.length <= READY_LOG_CAP, `rows kept: ${st.ready_log.length}`);
  assert.ok(st.ready_log_dropped > 0);
  assert.ok(st.ready_log.some((r) => !r.claimed_at), "the open row stays");
});

// ---------------------------------------------------------------------------------------------------------------
// finished_at
// ---------------------------------------------------------------------------------------------------------------
test("finished_at: a worker's span ends when its file was written; finished -> recorded is the orchestrator's time", () => {
  const events = [
    ev(0, "implementation run created: 1 tasks, 0 merge checks, 1 verification commands"),
    ev(1, "wave 1 routed: picked T-1"),
    ev(2, "lane L-1 (T-1) iteration 1 assigned"),
    ev(12, "lane L-1 iteration 1 recorded: all checks passed -> attesting"),
    ev(13, "lane L-1 attest assigned to codex on abc1234567"),
    ev(20, "lane L-1 attested FIXED by codex -> done"),
    ev(25, "wave 1 merge assigned: L-1"),
    ev(40, "wave 1 merge recorded: 1 merged, 0 conflicts, 0 failing checks"),
  ];
  const lanes = [{ id: "L-1", task_id: "T-1", wave: 1, history: [{ iter: 1, finished_at: at(7), all_passed: true }, { attest: "FIXED", by: "codex", ts: at(20), finished_at: at(16) }] }];
  const waves = [{ n: 1, merge: { finished_at: at(30), recorded_at: at(40) } }];
  const st = run(events, { lanes, waves });
  const iv = readyIntervals(st);
  const f = (k) => kind(iv, k)[0];
  assert.deepEqual([f("executor_finished").ready_at, f("executor_finished").claimed_at, f("executor_finished").claim_kind, f("executor_finished").minutes, f("executor_finished").waiting_on], [at(7), at(12), "iteration_recorded", 5, "orchestrator"]);
  assert.deepEqual([f("attester_finished").minutes, f("attester_finished").claim_kind, f("attester_finished").lane], [4, "attested", "L-1"]);
  assert.deepEqual([f("merge_finished").minutes, f("merge_finished").claim_kind, f("merge_finished").wave], [10, "merge_recorded", 1]);
  const s = readySummary(st);
  assert.equal(s.worker_minutes, 5 + 3 + 5, "executor 2..7, attester 13..16, merge 25..30");
  assert.equal(s.total_wall_minutes, 40);
  identity(s);
  // without finished_at the same events are all worker time, as before
  const plain = readySummary(run(events, { lanes: lanes.map((l) => ({ ...l, history: l.history.map(({ finished_at, ...h }) => h) })), waves: [{ n: 1, merge: { recorded_at: at(40) } }] }));
  assert.equal(plain.worker_minutes, 10 + 7 + 15);
  assert.equal(kind(readyIntervals(run(events, { lanes: [{ id: "L-1", task_id: "T-1", wave: 1, history: [] }] })), "executor_finished").length, 0);
  // the explicit log, written event by event, has the same rows
  const live = { kind: "implement", status: "open", created_at: events[0].ts, lanes: [{ id: "L-1", task_id: "T-1", wave: 1, history: [] }], waves: [], events: [] };
  for (const e of events) {
    live.events.push(e);
    if (e.what.includes("iteration 1 recorded")) live.lanes[0].history.push(lanes[0].history[0]);
    if (e.what.includes("attested FIXED")) live.lanes[0].history.push(lanes[0].history[1]);
    if (e.what.includes("merge recorded")) live.waves.push(waves[0]);
    recordEvent(live, e.what, e.ts);
  }
  assert.ok(live.ready_log.some((r) => r.action === "executor_finished" && r.finished === true && r.claim === "iteration_recorded"));
  const now = new Date(T0 + 41 * MIN);
  assert.deepEqual(flat(readyIntervals(live, { now })), flat(readyIntervals(withoutLog(live), { now })));
});

test("finished_at: one outside the assignment (before it started, or not before the record) changes nothing; an unanswered attest and a re-attest each have their own", () => {
  const events = [
    ev(0, "implementation run created: 1 tasks, 0 merge checks, 1 verification commands"),
    ev(1, "wave 1 routed: picked T-1"),
    ev(2, "lane L-1 (T-1) iteration 1 assigned"),
    ev(12, "lane L-1 iteration 1 recorded: all checks passed -> attesting"),
    ev(13, "lane L-1 attest assigned to codex on abc1234567"),
    ev(20, "lane L-1 attestation not recorded: flag(s) J-1 unanswered — re-attest"),
    ev(21, "lane L-1 attest assigned to codex on abc1234567"),
    ev(30, "lane L-1 attested PARTIAL by codex -> checking"),
  ];
  const mk = (iterFin, unrecFin, attFin) => run(events, { lanes: [{ id: "L-1", task_id: "T-1", wave: 1, history: [{ iter: 1, finished_at: iterFin }, { attest_unrecorded: "FIXED", ts: at(20), finished_at: unrecFin }, { attest: "PARTIAL", ts: at(30), finished_at: attFin }] }] });
  const none = readySummary(mk(at(1), at(40), at(30))); // before the assignment, after the record, equal to it
  assert.equal(none.worker_minutes, 10 + 7 + 9);
  const iv = readyIntervals(mk(at(7), at(16), at(25)));
  assert.deepEqual(kind(iv, "attester_finished").map((r) => [r.ready_at, r.claim_kind, r.minutes]).sort(), [[at(16), "attest_unanswered", 4], [at(25), "attested", 5]].sort());
  assert.equal(kind(iv, "executor_finished").length, 1);
  identity(readySummary(mk(at(7), at(16), at(25))));
});

test("finished_at: a verification retry gives a wave a second merge, each with its own finished_at, in the log as in the derivation", () => {
  const events = [
    ev(0, "implementation run created: 1 tasks, 0 merge checks, 1 verification commands"),
    ev(1, "wave 1 routed: merge-only"),
    ev(2, "wave 1 merge assigned: (no lanes)"),
    ev(12, "wave 1 merge recorded: 0 merged, 0 conflicts, 1 failing checks"),
    ev(14, "wave 1 verification retry 1"),
    ev(15, "wave 1 merge assigned: (no lanes)"),
    ev(30, "wave 1 merge recorded: 0 merged, 0 conflicts, 0 failing checks"),
  ];
  const waves = [{ n: 1, verification_attempts: [{ merge: { finished_at: at(8), recorded_at: at(12) } }], merge: { finished_at: at(20), recorded_at: at(30) } }];
  const live = replay(events, { extra: { waves } });
  const rows = readyIntervals(live).filter((r) => r.ready_kind === "merge_finished");
  assert.deepEqual(rows.map((r) => [r.ready_at, r.claimed_at, r.minutes]), [[at(8), at(12), 4], [at(20), at(30), 10]], "the second record uses the second merge's finished_at, not the first");
  assert.deepEqual(flat(readyIntervals(live)), flat(readyIntervals(withoutLog(live))));
  identity(readySummary(live));
});

test("readyBrief: the totals, what is ready now and the longest three, nothing else", () => {
  const events = [ev(0, "implementation run created: 2 tasks, 0 merge checks, 1 verification commands"), ev(1, "wave 1 routed: picked T-1"), ev(10, "lane L-1 (T-1) iteration 1 assigned")];
  const st = run(events, { status: "open" });
  const b = readyBrief(st, { now: at(100) });
  assert.deepEqual(Object.keys(b), ["source", "total_wall_minutes", "worker_minutes", "ready_minutes", "other_minutes", "open", "longest"]);
  assert.equal(b.total_wall_minutes, 100);
  assert.equal(b.worker_minutes, 90);
  assert.equal(b.open, null === b.open ? null : b.open);
  assert.ok(b.longest.length <= 3);
  const many = run(Array.from({ length: 12 }, (_, k) => (k % 2 ? ev(k * 3, `lane L-${k} (T-${k}) iteration 1 assigned`) : ev(k * 3, `wave ${k} routed: merge-only`))), { status: "closed" });
  assert.ok(readyBrief(many).longest.length <= 3);
});

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
