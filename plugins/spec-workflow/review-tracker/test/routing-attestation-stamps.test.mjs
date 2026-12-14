// The attester lock and the tier floor of the model-routing plan (step 5) on current-format state. A run's saved state is
// read only by the format that wrote it (tracker_format), so every attestation attempt carries its own stamp on the task
// (`attest_runs`: the verdict and the tier it launched at) and nothing is recovered from older records. Expected values
// come from the plan's rule: a fixed-settings attestation that returned PARTIAL or NOT-FIXED locks the task's later
// attestations at the fixed settings (live only); a tier an attester ran is a floor the next launch never goes below (AC-7).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { attestationLocked, registerImplTools } from "../server/impl.mjs";
import { defaultMenu } from "../server/router.mjs";
import { resetRouting, setFake } from "./routing-fixtures.mjs";

test("the lock holds for a fixed-settings defect verdict and releases for one that ran a tier", () => {
  for (const verdict of ["PARTIAL", "NOT-FIXED"]) {
    assert.equal(attestationLocked({ attest_runs: [{ verdict, ran_tier: null }] }, "live"), true, `${verdict} at the fixed settings`);
    for (const tier of ["quick", "standard", "high"]) {
      assert.equal(attestationLocked({ attest_runs: [{ verdict, ran_tier: tier }] }, "live"), false, `${verdict} at ${tier}`);
    }
  }
  assert.equal(attestationLocked({ attest_runs: [{ verdict: "FIXED", ran_tier: null }] }, "live"), false, "a FIXED verdict locks nothing");
});

test("an earlier fixed-settings defect keeps the lock beside later stamps", () => {
  const runs = [
    { verdict: "PARTIAL", ran_tier: null },
    { verdict: "PARTIAL", ran_tier: "high" },
    { verdict: "FIXED", ran_tier: "high" },
  ];
  assert.equal(attestationLocked({ attest_runs: runs }, "live"), true);
});

test("the lock applies in live only, and a task with no stamps is not locked", () => {
  const runs = [{ verdict: "NOT-FIXED", ran_tier: null }];
  assert.equal(attestationLocked({ attest_runs: runs }, "shadow"), false);
  assert.equal(attestationLocked({ attest_runs: runs }, "off"), false);
  assert.equal(attestationLocked({ id: "T-1" }, "live"), false);
  assert.equal(attestationLocked({ attest_runs: [] }, "live"), false);
  assert.throws(() => attestationLocked({ attest_runs: "x" }, "live"), /not a list/);
});

// ---- the real assign/record writes: one stamp per verdict, with the tier the attempt launched at ----

const drive = () => {
  const task = {
    id: "T-1", status: "active", title: "Change the parser",
    step_text: "Change the parser. Files: `src/parser.mjs`.",
    files: ["src/parser.mjs"], local_checks: [], history: [],
  };
  const lane = {
    id: "L-1", task_id: task.id, wave: 1, status: "attesting", executor: "claude",
    worktree: "/routing-attestation-stamps/worktree", out_dir: "/routing-attestation-stamps/iter-1",
    last_head_sha: "b".repeat(40), iterations: 1, history: [{ iter: 1 }],
  };
  const state = {
    repo: "/routing-attestation-stamps", run_id: "stamps", slug: "stamps", handover: 1,
    executor: "claude", attester: "codex", attester_model: "gpt-6-luna", attester_effort: "high",
    routing: { mode: "live", menu: defaultMenu(), ceiling: null, decisions: [] },
    tasks: [task], lanes: [lane], waves: [{ n: 1, base_sha: "a".repeat(40) }],
    wave: 1, lane_iter_cap: 5, repro_handoff: false,
  };
  return { task, lane, state };
};

// one clock tick per call, so two separate nowIso calls can never read as one verdict timestamp
const clock = () => {
  let n = 0;
  return () => `2026-12-03T10:00:${String(++n).padStart(2, "0")}Z`;
};

const registerDriven = (t, state) => {
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error, loadRun: () => state, saveRun() {}, requireOpen() {}, pushEvent() {},
    laneBase: (name) => name, resolveCompanion: (name) => `/routing-attestation-stamps/${name}-companion.mjs`,
    shq: (value) => `'${value}'`, nowIso: clock(),
    git: () => "1\t0\tsrc/parser.mjs\0",
  });
  const files = new Map();
  t.mock.method(fs, "writeFileSync", (file, value) => files.set(file, value));
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => (files.has(file) ? files.get(file) : readFileSync(file, ...args)));
  return { tools, files };
};

test("an unrecorded verdict stamps the task with its own verdict and the tier it launched at", (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  process.env.REVIEW_TRACKER_REX = "0";
  const { task, lane, state } = drive();
  lane.facts = { integrity_flags: { likely_weakened: [{ file: "tests/parser.test.mjs", why: "assertion removed" }] } };
  const { tools, files } = registerDriven(t, state);
  const args = { run_id: state.run_id, lane_id: lane.id };
  const assigned = tools.assign_lane_attest.run(args);
  files.set(assigned.output_file, "ATTEST T-1: NOT-FIXED — The parser still drops empty inputs.\n");
  assert.equal(tools.record_lane_attest.run(args).needs_reattest, true);

  assert.equal(state.routing.decisions[0]?.ran?.tier, "quick", "the fake routed the attempt at quick");
  assert.equal(task.attest_runs.length, 1);
  const stamp = task.attest_runs[0];
  assert.equal(stamp.verdict, "NOT-FIXED");
  assert.equal(stamp.ran_tier, "quick");
  assert.equal(stamp.ran_tier, lane.attest.routing?.tier);
  assert.equal(stamp.ts, lane.history.find((h) => h.attest_unrecorded).ts, "the stamp and its history row share one timestamp");
});

test("a recorded verdict stamps the task with its own verdict and the tier it launched at", (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  process.env.REVIEW_TRACKER_REX = "0";
  const { task, lane, state } = drive();
  const { tools, files } = registerDriven(t, state);
  const args = { run_id: state.run_id, lane_id: lane.id };
  const assigned = tools.assign_lane_attest.run(args);
  files.set(assigned.output_file, "ATTEST T-1: PARTIAL — One acceptance check has no coverage.\n");
  assert.equal(tools.record_lane_attest.run(args).stance, "PARTIAL");

  assert.equal(task.attest_runs.length, 1);
  const stamp = task.attest_runs[0];
  assert.equal(stamp.verdict, "PARTIAL");
  assert.equal(stamp.ran_tier, "quick");
  assert.equal(stamp.ts, lane.attest.recorded_at);
  assert.equal(stamp.ts, lane.history.find((h) => h.attest).ts, "the stamp and its history row share one timestamp");
});

// ---- the floor of the next launch (AC-7): a tier an attester ran raises it, wherever the current-format state keeps it ----

const floorLaunch = (t, { decisions = [], stamps }) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  process.env.REVIEW_TRACKER_REX = "0";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "routing-attestation-stamps-"));
  const lane = {
    id: "L-1", task_id: "T-1", wave: 1, status: "attesting", executor: "claude",
    worktree: "/routing-attestation-stamps/worktree", out_dir: "/routing-attestation-stamps/iteration",
    iterations: 2, last_head_sha: "b".repeat(40), attest_count: 1,
    history: [{ iter: 1, head_sha: "a".repeat(40) }, { attest: "PARTIAL", reviewed_iter: 1, snapshot: "a".repeat(40) }, { iter: 2, head_sha: "b".repeat(40) }],
  };
  const state = {
    repo: root, run_id: "stamps-floor", slug: "stamps-floor", handover: 1,
    executor: "claude", attester: "codex", attester_effort: "low",
    routing: { mode: "live", menu: defaultMenu(), ceiling: null, decisions },
    tasks: [{
      id: "T-1", status: "active", title: "Update the parser", step_text: "Update the parser.",
      files: ["src/parser.mjs"], local_checks: [], history: [], attest_runs: stamps,
    }],
    lanes: [lane], waves: [{ n: 1, base_sha: "a".repeat(40) }], wave: 1,
    lane_iter_cap: 5, repro_handoff: false,
  };
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error, loadRun: () => state, saveRun() {}, requireOpen() {}, pushEvent() {},
    laneBase: (name) => name, resolveCompanion: (name) => path.join(root, `${name}.mjs`),
    shq: (value) => `'${value}'`, nowIso: () => "2026-12-03T10:01:00.000Z",
    git: () => "1\t0\tsrc/parser.mjs\0",
  });
  const mocked = t.mock.method(fs, "writeFileSync", () => {});
  let assigned;
  try {
    assigned = tools.assign_lane_attest.run({ run_id: state.run_id, lane_id: lane.id });
  } finally {
    mocked.mock.restore();
  }
  return { command: assigned.command, decision: state.routing.decisions.at(-1) ?? null };
};

test("a high-tier verdict stamp floors the next launch at high even when its routing decision is absent", (t) => {
  const { command, decision } = floorLaunch(t, { stamps: [{ ts: "2026-12-03T09:30:00.000Z", verdict: "PARTIAL", ran_tier: "high" }] });
  assert.match(command, / --effort high\b/);
  assert.equal(decision?.ran?.tier, "high");
});

test("a FIXED verdict's tier floors the next launch too", (t) => {
  const { decision } = floorLaunch(t, { stamps: [{ ts: "2026-12-03T09:30:00.000Z", verdict: "FIXED", ran_tier: "high" }] });
  assert.equal(decision?.ran?.tier, "high");
});

test("a saved attester decision at high floors the next launch at high", (t) => {
  const { decision } = floorLaunch(t, { decisions: [{ point: "attester", task_id: "T-1", lane: "L-1", mode: "live", iteration: 1, ran: { tier: "high" } }] });
  assert.equal(decision?.ran?.tier, "high");
});

test("a fixed-settings defect stamp holds the next attestation at the fixed settings", (t) => {
  const { decision } = floorLaunch(t, { stamps: [{ ts: "2026-12-03T09:30:00.000Z", verdict: "PARTIAL", ran_tier: null }] });
  assert.equal(decision?.ran?.tier ?? null, null);
});

// ---- a retry assigned with routing off (it launches no tier and saves no decision) neither erases an earlier tier floor nor ----
// ---- releases an earlier fixed-settings lock when live routing resumes: the earlier stamps are still there to be read     ----

const offRetryThenLive = (t, stamps, offVerdict) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  process.env.REVIEW_TRACKER_REX = "0";
  const { task, lane, state } = drive();
  task.attest_runs = stamps;
  lane.attest_count = 1;
  const { tools, files } = registerDriven(t, state);
  const args = { run_id: state.run_id, lane_id: lane.id };
  state.routing.mode = "off";
  const offAssigned = tools.assign_lane_attest.run(args);
  assert.equal(state.routing.decisions.length, 0, "routing off saves no decision");
  files.set(offAssigned.output_file, `ATTEST T-1: ${offVerdict} — checked.\n`);
  tools.record_lane_attest.run(args);
  assert.equal(task.attest_runs.at(-1).ran_tier, null, "the off retry launched no tier");
  lane.status = "attesting";
  state.routing.mode = "live";
  const liveAssigned = tools.assign_lane_attest.run(args);
  return { decision: state.routing.decisions.at(-1), command: liveAssigned.command };
};

test("a routing-off retry does not erase an earlier high floor when routing resumes", (t) => {
  const { decision, command } = offRetryThenLive(t, [{ ts: "2026-12-03T09:30:00.000Z", verdict: "PARTIAL", ran_tier: "high" }], "FIXED");
  assert.equal(decision?.ran?.tier, "high");
  assert.match(command, / --model 'gpt-6-luna' --effort xhigh\b/);
});

test("a routing-off retry does not release an earlier fixed-settings lock when routing resumes", (t) => {
  const { decision } = offRetryThenLive(t, [{ ts: "2026-12-03T09:30:00.000Z", verdict: "PARTIAL", ran_tier: null }], "FIXED");
  assert.equal(decision?.fixed, "earlier attestation ran fixed settings");
  assert.equal(decision?.ran?.tier ?? null, null);
});

test("a routing-off retry that returns a defect adds its own fixed-settings lock", (t) => {
  const { decision } = offRetryThenLive(t, [{ ts: "2026-12-03T09:30:00.000Z", verdict: "FIXED", ran_tier: "quick" }], "NOT-FIXED");
  assert.equal(decision?.fixed, "earlier attestation ran fixed settings");
});

// ---- the cases the older-history recovery used to guess at, on the stamps a current-format run writes ----

test("a later routed attempt cannot release an earlier fixed-settings defect: the stamps keep each verdict with its own tier", () => {
  const stamps = [
    { ts: "t1", verdict: "PARTIAL", ran_tier: null },
    { ts: "t2", verdict: "FIXED", ran_tier: "quick" },
  ];
  assert.equal(attestationLocked({ attest_runs: stamps }, "live"), true);
});

test("a later fixed-settings verdict cannot impose a lock on an earlier high-tier defect it did not produce", () => {
  const stamps = [
    { ts: "t1", verdict: "PARTIAL", ran_tier: "high" },
    { ts: "t2", verdict: "FIXED", ran_tier: null },
  ];
  assert.equal(attestationLocked({ attest_runs: stamps }, "live"), false);
});
