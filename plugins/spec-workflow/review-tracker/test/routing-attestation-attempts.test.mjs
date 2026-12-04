// The recovered attestation verdicts of the model-routing plan's attester lock (step 5, F-021 recovery): a
// defect verdict is bound to the settings of the ONE attestation attempt that actually produced it, and nothing
// recorded later changes that binding or hides it — not a newer assignment on the same lane, not a newer stamp
// on the task, not a decision saved by a different attempt of the same iteration. The binding is recorded with
// the verdict and read in a fixed order, the first source winning: the row's own ran_tier, the stamp sharing its
// ts and verdict, the stored assignment that returned the row, a decision of a fully accounted lane
// (attest_count equals the lane's attester decisions), else unknown — and unknown holds the lock like the fixed
// settings, because nothing shows a launch at least as strong as them. The lock releases only when
// the attempt that produced the defect is identified and its launch tier is one the policy knows; every state
// that leaves the attempt unidentified holds the fixed settings. These are direct unit cases of the four
// behaviours: a pending newer assignment, an unrecorded defect verdict, the first stamp after the upgrade, and
// the legitimate release — plus the binding rules themselves and the real record_lane_attest writes (one ts per
// verdict on the stamp and the row; the tier on the row). Expected values come from that rule, not from the
// recovery code.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { attestationLocked, registerImplTools } from "../server/impl.mjs";
import { defaultMenu } from "../server/router.mjs";
import { resetRouting, setFake } from "./routing-fixtures.mjs";

const firstHead = "a".repeat(40);
const nextHead = "b".repeat(40);

function stateOf(lane, decisions) {
  return { lanes: [lane], routing: { mode: "live", decisions } };
}

test("a stored assignment that has produced no verdict yet says nothing about an earlier fixed-settings verdict", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "NOT-FIXED", reviewed_iter: 1, snapshot: firstHead },
      { iter: 2, head_sha: nextHead },
    ],
    attest: { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: null } },
  };
  const decisions = [
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "quick" } },
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 2, mode: "live", ran: { tier: "standard" } },
  ];
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, decisions)),
    true,
    "two attempts ran the lane's attester decisions and the verdict cannot be told between them",
  );
});

test("an unrecorded defect verdict is bound to the stored assignment that returned it, not to the abandoned decision of its iteration", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 1,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest_unrecorded: "NOT-FIXED", snapshot: firstHead, unanswered_flags: ["J-1"] },
    ],
    attest: { stance: null, iteration: 1, snapshot: firstHead, routing: { tier: null }, needs_reattest: ["J-1"] },
  };
  const decisions = [
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "quick" } },
  ];
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, decisions)),
    true,
    "the stored assignment ran the fixed settings and left the verdict unrecorded; the quick decision was abandoned",
  );
});

test("the first stamp written after the upgrade does not supersede an earlier legacy fixed-settings defect", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead },
      { iter: 2, head_sha: nextHead },
    ],
    attest: { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: null } },
  };
  assert.equal(
    attestationLocked({ id: "T-1", attest_runs: [{ verdict: "FIXED", ran_tier: null }] }, "live", stateOf(lane, [
      { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: null } },
      { point: "attester", task_id: "T-1", lane: "L-1", iteration: 2, mode: "live", ran: { tier: null } },
    ])),
    true,
    "the stamps are an addition to the recovered history, never a replacement for it",
  );
});

test("a defect verdict whose own attempt ran at a known tier releases the lock", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 1,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead },
    ],
    attest: { stance: "PARTIAL", iteration: 1, snapshot: firstHead, routing: { tier: "quick" } },
  };
  const decisions = [
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "quick" } },
  ];
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, decisions)),
    false,
    "the stored assignment produced the verdict at quick, so monotonicity covers the next attestation",
  );
});

// ---- rule 1: the row's own ran_tier, and nothing recorded later overrides it ----

test("a row's own ran_tier survives a newer pending assignment and a newer verdict", () => {
  const ts = "2026-12-03T10:00:00.000Z";
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "NOT-FIXED", reviewed_iter: 1, snapshot: firstHead, ran_tier: null },
      { iter: 2, head_sha: nextHead },
      { attest_unrecorded: "FIXED", snapshot: nextHead, ran_tier: "high", ts, unanswered_flags: ["J-1"] },
    ],
    attest: { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: "high" }, needs_reattest: ["J-1"] },
  };
  const decisions = [
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "quick" } },
  ];
  assert.equal(
    attestationLocked({ id: "T-1", attest_runs: [{ ts, verdict: "FIXED", ran_tier: "high" }] }, "live", stateOf(lane, decisions)),
    true,
    "the NOT-FIXED row carries ran_tier null from its own attempt; the newer FIXED stamp, the pending assignment and the abandoned quick decision change nothing",
  );
});

test("a known ran_tier on a defect row releases the lock even while a newer assignment is pending", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "NOT-FIXED", reviewed_iter: 1, snapshot: firstHead, ran_tier: "quick" },
      { iter: 2, head_sha: nextHead },
    ],
    attest: { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: "standard" } },
  };
  const decisions = [
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "standard" } },
  ];
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, decisions)),
    false,
    "the binding is on the row: the attempt that recorded the defect launched at quick, so no later assignment imposes the fixed settings",
  );
});

// ---- rule 2: the stamp of the same verdict event, linked by ts and verdict ----

test("a row without ran_tier takes the tier of the stamp sharing its ts and verdict", () => {
  const ts = "2026-12-03T09:30:00.000Z";
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead, ts },
      { iter: 2, head_sha: nextHead },
    ],
    attest: { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: "high" } },
  };
  const decisions = [
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "high" } },
  ];
  assert.equal(
    attestationLocked({ id: "T-1", attest_runs: [{ ts, verdict: "PARTIAL", ran_tier: "high" }] }, "live", stateOf(lane, decisions)),
    false,
    "the stamp recorded launch tier high for this verdict event; a pending reassignment cannot make the verdict unknown",
  );
});

test("a row links only to the stamp with its own ts and verdict", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead, ts: "2026-12-03T09:30:00.000Z" },
      { iter: 2, head_sha: nextHead },
    ],
    attest: { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: "high" } },
  };
  assert.equal(
    attestationLocked({ id: "T-1", attest_runs: [{ ts: "2026-12-03T09:30:00.001Z", verdict: "PARTIAL", ran_tier: "high" }] }, "live", stateOf(lane, [])),
    true,
    "a different ts is a different verdict event: the row stays unidentified and holds",
  );
  assert.equal(
    attestationLocked({ id: "T-1", attest_runs: [{ ts: "2026-12-03T09:30:00.000Z", verdict: "FIXED", ran_tier: "high" }] }, "live", stateOf(lane, [])),
    true,
    "a different verdict is a different verdict event: the row stays unidentified and holds",
  );
});

test("stamps that disagree on the tier of one verdict event leave it unknown", () => {
  const ts = "2026-12-03T09:30:00.000Z";
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead, ts },
      { iter: 2, head_sha: nextHead },
    ],
    attest: { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: "high" } },
  };
  assert.equal(
    attestationLocked({ id: "T-1", attest_runs: [{ ts, verdict: "PARTIAL", ran_tier: "high" }, { ts, verdict: "PARTIAL", ran_tier: null }] }, "live", stateOf(lane, [])),
    true,
    "two events on one ts cannot be told apart, so the row holds like the fixed settings",
  );
});

// ---- rule 4: a decision speaks only for a fully accounted lane ----

test("an accounted lane takes its one matching decision's tier; without the counter no decision may speak", () => {
  const laneOf = (extra) => ({
    id: "L-1",
    task_id: "T-1",
    iterations: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead },
      { iter: 2, head_sha: nextHead },
    ],
    attest: { stance: null, iteration: 2, snapshot: nextHead, routing: { tier: "high" } },
    ...extra,
  });
  const decisions = [
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "standard" } },
  ];
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(laneOf({ attest_count: 1 }), decisions)),
    false,
    "the counter says every attempt was decided, so the one decision for iteration 1 is the attempt that recorded the verdict",
  );
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(laneOf({}), decisions)),
    true,
    "without the counter the decision cannot be told from an abandoned attempt's, and the verdict holds",
  );
});

test("two decided attempts for one iteration leave the tier unknown", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 1,
    attest_count: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead },
    ],
  };
  const decisions = [
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "quick" } },
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "standard" } },
  ];
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, decisions)),
    true,
    "an abandoned attempt's decision cannot be told from the recorded one for the same iteration",
  );
});

test("a counter above the decisions (a killed attempt) holds the lock", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    iterations: 1,
    attest_count: 2,
    history: [
      { iter: 1, head_sha: firstHead },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: firstHead },
    ],
  };
  const decisions = [
    { point: "attester", task_id: "T-1", lane: "L-1", iteration: 1, mode: "live", ran: { tier: "standard" } },
  ];
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, decisions)),
    true,
    "one attempt never saved a decision (killed, or the kill switch): the surviving decision is not provably the attempt that recorded the verdict",
  );
});

// ---- the real record_lane_attest writes: one ts per verdict on the stamp and the row, the tier on the row ----

const drive = () => {
  const task = {
    id: "T-1", status: "active", title: "Change the parser",
    step_text: "Change the parser. Files: `src/parser.mjs`.",
    files: ["src/parser.mjs"], local_checks: [], history: [],
  };
  const lane = {
    id: "L-1", task_id: task.id, wave: 1, status: "attesting", executor: "claude",
    worktree: "/routing-attestation-attempts/worktree", out_dir: "/routing-attestation-attempts/iter-1",
    last_head_sha: "b".repeat(40), iterations: 1, history: [{ iter: 1 }],
  };
  const state = {
    repo: "/routing-attestation-attempts", run_id: "attempts", slug: "attempts", handover: 1,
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
    laneBase: (name) => name, resolveCompanion: (name) => `/routing-attestation-attempts/${name}-companion.mjs`,
    shq: (value) => `'${value}'`, nowIso: clock(),
    git: () => "1\t0\tsrc/parser.mjs\0",
  });
  const files = new Map();
  t.mock.method(fs, "writeFileSync", (file, value) => files.set(file, value));
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => (files.has(file) ? files.get(file) : readFileSync(file, ...args)));
  return { tools, files };
};

test("the unrecorded-verdict path stamps and rows one verdict with the same ts and tier", (t) => {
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

  const stamp = task.attest_runs[0];
  const row = lane.history.find((h) => h.attest_unrecorded);
  assert.equal(state.routing.decisions[0]?.ran?.tier, "quick", "the fake routed the attempt at quick");
  assert.equal(stamp.ts, row.ts, "one timestamp per verdict: the stamp and its history row share ts");
  assert.notEqual(stamp.ts, lane.attest.assigned_at, "the clock ticks per call, so equal ts means one nowIso call");
  assert.equal(stamp.verdict, row.attest_unrecorded);
  assert.equal(stamp.ran_tier, row.ran_tier);
  assert.equal(stamp.ran_tier, lane.attest.routing?.tier);
  assert.equal(stamp.ran_tier, "quick");
});

test("the recorded-verdict path stamps and rows one verdict with the same ts and tier", (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  process.env.REVIEW_TRACKER_REX = "0";
  const { task, lane, state } = drive();
  const { tools, files } = registerDriven(t, state);
  const args = { run_id: state.run_id, lane_id: lane.id };
  const assigned = tools.assign_lane_attest.run(args);
  files.set(assigned.output_file, "ATTEST T-1: PARTIAL — One acceptance check has no coverage.\n");
  assert.equal(tools.record_lane_attest.run(args).stance, "PARTIAL");

  const stamp = task.attest_runs[0];
  const row = lane.history.find((h) => h.attest);
  assert.equal(state.routing.decisions[0]?.ran?.tier, "quick", "the fake routed the attempt at quick");
  assert.equal(stamp.ts, row.ts, "one timestamp per verdict: the stamp and its history row share ts");
  assert.equal(stamp.ts, lane.attest.recorded_at);
  assert.equal(stamp.verdict, row.attest);
  assert.equal(stamp.ran_tier, row.ran_tier);
  assert.equal(stamp.ran_tier, lane.attest.routing?.tier);
  assert.equal(stamp.ran_tier, "quick");
});

// ---- the attempt that returned a row claims at most that one row, and a decision speaks only on an ----
// ---- accounted lane where no decision lacks an iteration (expected values from the binding rule)   ----

const snapshot = "c".repeat(40);

const decisionFor = (lane, extra) => ({ point: "attester", task_id: "T-1", lane: lane.id, mode: "live", ...extra });

test("an unanswered retry on one snapshot cannot lend its tier to the legacy fixed-settings verdict before it", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    attest_count: 2,
    history: [
      { iter: 1, head_sha: snapshot },
      { attest_unrecorded: "NOT-FIXED", snapshot, unanswered_flags: ["J-1"] },
      { attest_unrecorded: "NOT-FIXED", snapshot, ran_tier: "high", unanswered_flags: ["J-1"] },
    ],
    attest: { stance: null, iteration: 1, snapshot, needs_reattest: ["J-1"], routing: { tier: "high" } },
  };
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, [decisionFor(lane, { iteration: 1, ran: { tier: "high" } })])),
    true,
    "the stored retry claims at most its own (tiered) verdict; the earlier fixed-settings verdict stays unidentified",
  );
});

test("a stored assignment that recorded a legacy PARTIAL claims at most the last row on its snapshot", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    attest_count: 2,
    history: [
      { iter: 1, head_sha: snapshot },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot },
    ],
    attest: { stance: "PARTIAL", iteration: 1, snapshot, routing: { tier: "high" } },
  };
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, [decisionFor(lane, { iteration: 1, ran: { tier: "high" } })])),
    true,
    "the first PARTIAL row is claimed by no attempt and the counter exceeds the decisions: it holds",
  );
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, [
      decisionFor(lane, { iteration: 1, ran: { tier: null } }),
      decisionFor(lane, { iteration: 1, ran: { tier: "high" } }),
    ])),
    true,
    "two decided attempts for one iteration leave the first row unidentified even on an accounted lane",
  );
});

test("a decision without an iteration makes a numbered verdict's attempt ambiguous", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    attest_count: 2,
    history: [{ iter: 1, head_sha: snapshot }, { attest: "PARTIAL", reviewed_iter: 1 }],
  };
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, [
      decisionFor(lane, { iteration: 1, ran: { tier: "high" } }),
      decisionFor(lane, { ran: { tier: null } }),
    ])),
    true,
    "the unnumbered decision could be the attempt that recorded the verdict",
  );
});

test("an unnumbered verdict may take the tier of the lane's only decision", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    attest_count: 1,
    history: [{ attest: "PARTIAL" }],
  };
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, [decisionFor(lane, { iteration: 1, ran: { tier: "high" } })])),
    false,
    "every attempt was decided, so the lone decision is the attempt, whatever iteration label it carries",
  );
});

test("a numbered verdict with exactly one numbered decision releases only on a known tier", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    attest_count: 1,
    history: [{ iter: 1, head_sha: snapshot }, { attest: "PARTIAL", reviewed_iter: 1 }],
  };
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, [decisionFor(lane, { iteration: 1, ran: { tier: "high" } })])),
    false,
    "the accounted decision for the row's iteration is the attempt that recorded it",
  );
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, [decisionFor(lane, { iteration: 1, ran: { tier: null } })])),
    true,
    "the attempt ran the fixed settings and the defect holds every later attestation there",
  );
});

test("a pending retry on a lane whose three attempts are all decided leaves the legacy verdict unknown", () => {
  const lane = {
    id: "L-1",
    task_id: "T-1",
    attest_count: 3,
    history: [{ iter: 1, head_sha: snapshot }, { attest_unrecorded: "NOT-FIXED", snapshot, unanswered_flags: ["J-1"] }],
    attest: { stance: null, iteration: 1, snapshot, routing: { tier: "high" } },
  };
  assert.equal(
    attestationLocked({ id: "T-1" }, "live", stateOf(lane, [
      decisionFor(lane, { iteration: 1, ran: { tier: null } }),
      decisionFor(lane, { iteration: 1, ran: { tier: "high" } }),
      decisionFor(lane, { iteration: 1, ran: { tier: "high" } }),
    ])),
    true,
    "three decided attempts for the iteration: no single decision is provably the one that recorded the verdict",
  );
});

// ---- the floor of the next launch (AC-7: the attester tier sequence never decreases): a high verdict ----
// ---- raises it from every recovered source; an unidentified defect holds the fixed settings instead ----

const floorLaunch = (t, { lane, decisions = [], stamps }) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  process.env.REVIEW_TRACKER_REX = "0";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "routing-attestation-attempts-"));
  const state = {
    repo: root, run_id: "attempts-floor", slug: "attempts-floor", handover: 1,
    executor: "claude", attester: "codex", attester_effort: "low",
    routing: { mode: "live", menu: defaultMenu(), ceiling: null, decisions },
    tasks: [{
      id: "T-1", status: "active", title: "Update the parser", step_text: "Update the parser.",
      files: ["src/parser.mjs"], local_checks: [], history: [],
      ...(stamps === undefined ? {} : { attest_runs: stamps }),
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

const floorLane = (extra = {}) => ({
  id: "L-1", task_id: "T-1", wave: 1, status: "attesting", executor: "claude",
  worktree: "/routing-attestation-attempts/worktree", out_dir: "/routing-attestation-attempts/iteration",
  iterations: 2, last_head_sha: "b".repeat(40), attest_count: 1, history: [], ...extra,
});

const floorRow = (extra = {}) => ({ attest: "PARTIAL", reviewed_iter: 1, snapshot: "a".repeat(40), ...extra });

const floorHistory = (row) => [{ iter: 1, head_sha: "a".repeat(40) }, row, { iter: 2, head_sha: "b".repeat(40) }];

const highLaunch = (label, t, setup) => {
  const { command, decision } = floorLaunch(t, setup);
  assert.match(command, / --effort high\b/, `${label}: the recovered high verdict must floor the launch`);
  assert.equal(decision?.ran?.tier, "high", `${label}: the launch ran the high tier`);
};

test("the floor reads a recovered high verdict from the row's own ran_tier", (t) => {
  highLaunch("row ran_tier", t, { lane: floorLane({ history: floorHistory(floorRow({ ran_tier: "high" })) }) });
});

test("the floor reads a recovered high verdict from the stamp sharing the row's ts", (t) => {
  const ts = "2026-12-03T09:30:00.000Z";
  highLaunch("stamp by ts", t, {
    lane: floorLane({ history: floorHistory(floorRow({ ts })) }),
    stamps: [{ ts, verdict: "PARTIAL", ran_tier: "high" }],
  });
});

test("the floor reads a recovered high verdict from the stored assignment that recorded the row", (t) => {
  const first = "a".repeat(40);
  highLaunch("stored assignment", t, {
    lane: floorLane({
      history: floorHistory(floorRow()),
      attest: { stance: "PARTIAL", iteration: 1, snapshot: first, routing: { tier: "high" } },
    }),
  });
});

test("the floor reads a recovered high verdict from the accounted decision for the row's iteration", (t) => {
  const lane = floorLane({ history: floorHistory(floorRow()) });
  highLaunch("accounted decision", t, {
    lane,
    decisions: [{ point: "attester", task_id: "T-1", lane: lane.id, mode: "live", iteration: 1, ran: { tier: "high" } }],
  });
});

test("the floor counts a recovered FIXED verdict's tier too", (t) => {
  highLaunch("fixed row", t, { lane: floorLane({ history: floorHistory(floorRow({ attest: "FIXED", ran_tier: "high" })) }) });
});

test("an unidentified legacy defect holds the fixed settings instead of a routed launch", (t) => {
  const { decision } = floorLaunch(t, { lane: floorLane({ attest_count: undefined, history: floorHistory(floorRow()) }) });
  assert.equal(decision?.ran?.tier ?? null, null, "no attempt is identifiable: the launch runs the fixed settings");
});
