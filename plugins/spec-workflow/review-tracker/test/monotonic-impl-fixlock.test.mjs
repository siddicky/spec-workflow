import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, runtimeFor, drivers, read, write, refused } from "./helpers/realign.mjs";

const root = tmpRoot("rt-mono-fixlock-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
Object.assign(process.env, {
  HOME: path.join(root, "home"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
});
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools, computeGate } = await import("../server/review-tracker.mjs");
const d = drivers(tools);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const CLAIMS = ["AC-1", "AC-2", "AC-3"];
const RECEIPT = { argv: ["echo", "finding: ok"], line: "finding: ok" };
const FIXED_LINE = "finding: fixed";
let n = 0;
async function build(params = {}) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir);
  const docker = installFakeDocker(dir, { exec: [...execRules(CLAIMS), { when: "echo finding: ok", stdout: "finding: ok\n" }] });
  const repo = makeRepo(dir, "repo", { stateDir, files: { "README.md": "fixture\n" } });
  const plan = path.join(dir, "build.plan.md");
  write(plan, planText({ steps: 3 }));
  const all = { repro_citations: false, lane_iter_cap: 1, ...params };
  const run = await createNewRulesBuild(tools, dir, { repo, plan, plan_opts: { steps: 3 }, runtime: runtimeFor(CLAIMS), params: all });
  const call = { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(CLAIMS), ...all };
  return { run, repo, call, docker, state: () => read(run.state_file) };
}

const fill = (i, lines) => `mkdir -p src && echo ok > src/f${i}.txt && seq 1 ${lines} > src/app${i}.mjs && git add -A && git commit -qm f${i}`;
const gateTracker = (b) => path.join(b.run.output_dir, "gate", "review-run", "tracker.json");
const gateState = (b) => read(gateTracker(b));
const patchState = (b, fn) => { const st = b.state(); fn(st); write(b.run.state_file, st); };
const taskIn = (st, id) => st.tasks.find((t) => t.id === id);
const asFix = (b, ...ids) => patchState(b, (st) => { for (const id of ids) taskIn(st, id).source = "gate-finding"; });
const CLAIM = { scope_kind: "requirement", scope_ref: "AC-2", trigger: "a sync applies a change", consequence: "the change is lost" };
const NEW_SCOPE = { scope_kind: "new_scope", scope_ref: "AC-2", trigger: "a sync applies a change", consequence: "the retry count is unpinned" };

async function route(b, ...tasks) {
  await d.call("route_wave", { run_id: b.run.run_id, candidates: tasks.map((task_id) => ({ task_id })) });
}
async function runLane(b, task, lines) {
  const it = await d.iterate(b.run, task, fill(task.slice(2), lines));
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  await d.attest(b.run, it.lane.lane_id, task);
  return it.lane.lane_id;
}
async function landWave(b, tasks, lines = 40) {
  await route(b, ...tasks);
  for (const task of tasks) await runLane(b, task, lines);
  await d.merge(b.run);
  return b.state().waves.at(-1);
}
async function emptyWave(b, task) {
  await route(b, task);
  const it = await d.iterate(b.run, task, "true");
  assert.equal(it.rec.empty_diff, true);
  await d.merge(b.run);
  return b.state().waves.at(-1);
}
async function voteClean(gate) {
  for (const lane of gate.gate_lanes) {
    const prompt = path.join(root, `gate-${gate.gate_run_id}-${gate.cycle}-${lane.lane}.md`);
    write(prompt, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
    const review = `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\n${lane.role === "attack" ? "" : "VERDICT: SHIP\n"}`;
    const a = await d.call("assign_task", { run_id: gate.gate_run_id, lane: lane.lane, prompt_file: prompt });
    write(a.output_file, review);
    await d.call("record_result", { run_id: gate.gate_run_id, lane: lane.lane, exit_code: 0 });
  }
}
const openGate = (b) => d.call("open_wave_gate", { run_id: b.run.run_id });
async function receipt(gateId, claim, verdict = "verified", line = RECEIPT.line) {
  const dep = await tools.start_deployment.run({ run_id: gateId });
  try {
    const got = await tools.run_claim_check.run({ run_id: gateId, deployment_id: dep.deployment_id, claim, service: "web", argv: RECEIPT.argv, expected: line, verdict, observation: "fixture check", level: "unit" });
    assert.equal(got.outcome, verdict, JSON.stringify(got));
    return got.evidence_id;
  } finally {
    await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep.deployment_id });
  }
}
const addFinding = (gateId, fields) => d.call("ledger_add", { run_id: gateId, description: "src/app2.mjs:1 the retry count is not pinned by a test", evidence: "read src/app2.mjs", lane: "codex", ...fields });
async function adopt(gateId, id) {
  return d.call("adjudicate", { run_id: gateId, finding_id: id, disposition: "ADOPTED", evidence: await receipt(gateId, id) });
}

async function fixWave(params, { lines = 30, prep = null, fix = true } = {}) {
  const b = await build({ monotonic_gate: true, ...params });
  await landWave(b, ["T-1"]);
  const g1 = await openGate(b);
  assert.equal(g1.gate_scope.scope, "full", JSON.stringify(g1.gate_scope));
  await voteClean(g1);
  assert.equal((await d.call("record_wave_gate", { run_id: b.run.run_id })).gate, "OPEN");
  await landWave(b, ["T-2"], lines);
  if (fix) asFix(b, "T-2");
  if (prep) await prep(b);
  const g2 = await openGate(b);
  return { b, g1, g2 };
}
function assertLocked(b, gate) {
  assert.equal(gate.gate_scope.scope, "light", JSON.stringify(gate.gate_scope));
  assert.equal(gate.gate_scope.fix_only, true, JSON.stringify(gate.gate_scope));
  assert.deepEqual(gate.gate_lanes.map((l) => l.role), ["verify"]);
  const gs = gateState(b);
  assert.ok(gs.fix_lock_cycles?.[String(gate.cycle)], JSON.stringify(gs.fix_lock_cycles));
  assert.equal(gs.gate_routing.gate_scope, "light");
  assert.equal(b.state().waves.at(-1).gate_scope.fix_only, true);
}
function assertFullNoLock(b, gate, why = null) {
  assert.equal(gate.gate_scope.scope, "full", JSON.stringify(gate.gate_scope));
  assert.equal(Object.hasOwn(gate.gate_scope, "fix_only"), false, JSON.stringify(gate.gate_scope));
  if (why) assert.match(gate.gate_scope.why, why);
  const gs = gateState(b);
  assert.equal(gs.fix_lock_cycles?.[String(gate.cycle)], undefined, JSON.stringify(gs.fix_lock_cycles));
  assert.equal(gs.gate_routing.gate_scope, "full");
  assert.equal(Object.hasOwn(b.state().waves.at(-1).gate_scope, "fix_only"), false);
}
function assertNoLock(b, gate) {
  assert.equal(Object.hasOwn(gate.gate_scope, "fix_only"), false, JSON.stringify(gate.gate_scope));
  const gs = fs.existsSync(gateTracker(b)) ? gateState(b) : {};
  assert.equal(Object.keys(gs.fix_lock_cycles ?? {}).length, 0, JSON.stringify(gs.fix_lock_cycles));
}

test("P-4.1 standard light_gate_max_lines 0: an eligible fix-only wave gets a light scope-locked verify gate", async () => {
  const { b, g2 } = await fixWave({ light_gate_max_lines: 0 });
  assertLocked(b, g2);
  assert.equal(g2.gate_scope.lines, 31);
  assert.equal(g2.gate_scope.files, 2);
});

test("P-4.1 standard: a fix-only production diff above a positive light_gate_max_lines still locks; unflagged it is full", async () => {
  const { b, g2 } = await fixWave({ light_gate_max_lines: 20 }, { lines: 30 });
  assertLocked(b, g2);
  const plain = await build({ light_gate_max_lines: 20 });
  await landWave(plain, ["T-1"]);
  const p1 = await openGate(plain);
  await voteClean(p1);
  await d.call("record_wave_gate", { run_id: plain.run.run_id });
  await landWave(plain, ["T-2"], 30);
  asFix(plain, "T-2");
  const p2 = await openGate(plain);
  assert.equal(p2.gate_scope.scope, "full");
  assert.equal(p2.gate_scope.why, "31 changed lines > 20");
  assert.equal(Object.hasOwn(gateState(plain), "fix_lock_cycles"), false);
});

test("P-4.1 reduced: a fix-only wave on an integration boundary locks", async () => {
  const { b, g2 } = await fixWave({ review_policy: "reduced", review_boundary_interval: 1 });
  assertLocked(b, g2);
});

test("P-4.1 adaptive-v1: a fix-only wave on an integration boundary locks", async () => {
  const { b, g2 } = await fixWave({ review_policy: "adaptive-v1", review_boundary_interval: 1 });
  assertLocked(b, g2);
});

test("P-4.1 adaptive-v1: an unresolved wrapper-CMD reproduction that converged on iteration 2 does not stop the lock", async () => {
  const { b, g2 } = await fixWave({ review_policy: "adaptive-v1", review_boundary_interval: 1 }, {
    prep: (b) => patchState(b, (st) => {
      taskIn(st, "T-2").repros = [
        { id: "R-1", from_iter: 1, status: "unresolved", unresolved_kind: "command_shape", cmd: "npm test -- tests/r1.test.mjs", converged_note_id: "N-1" },
      ];
    }),
  });
  assertLocked(b, g2);
});

test("P-4.1 an earlier non-STAKES command/test-shape unresolved reproduction on a done fix task does not stop the lock", async () => {
  const { b, g2 } = await fixWave({ light_gate_max_lines: 0 }, {
    prep: (b) => patchState(b, (st) => {
      assert.equal(taskIn(st, "T-2").status, "done");
      taskIn(st, "T-2").repros = [
        { id: "R-1", status: "unresolved", unresolved_kind: "command_shape", cites: "AC-2 — \"the file exists\"" },
        { id: "R-2", status: "unresolved", unresolved_kind: "test_shape" },
      ];
    }),
  });
  assertLocked(b, g2);
});

test("P-4.1 a done fix task closed on an unconfirmed PARTIAL does not count toward replan for the lock", async () => {
  const { b, g2 } = await fixWave({ light_gate_max_lines: 0, replan_after: 1 }, {
    prep: (b) => patchState(b, (st) => {
      const t = taskIn(st, "T-2");
      t.accepted_on_unconfirmed = true;
      st.lanes.find((l) => l.task_id === "T-2").history.unshift({ attest: "PARTIAL", ts: "2000-01-01T00:00:00.000Z" });
    }),
  });
  assertLocked(b, g2);
});

test("P-4.1 adaptive-v1: a feature wave with an unresolved reproduction still escalates to full, converged or not", async () => {
  for (const converged of [false, true]) {
    const b = await build({ monotonic_gate: true, review_policy: "adaptive-v1", review_boundary_interval: 5 });
    await landWave(b, ["T-1"]);
    const g1 = await openGate(b);
    assert.equal(g1.gate_scope.scope, "light", JSON.stringify(g1.gate_scope));
    await voteClean(g1);
    await d.call("record_wave_gate", { run_id: b.run.run_id });
    await landWave(b, ["T-2"]);
    patchState(b, (st) => {
      taskIn(st, "T-2").repros = [{ id: "R-1", status: "unresolved", unresolved_kind: "command_shape", ...(converged ? { converged_note_id: "N-1" } : {}) }];
    });
    const g2 = await openGate(b);
    assertFullNoLock(b, g2, /^adaptive-v1: review left unresolved executable evidence$/);
  }
});

const STD = { light_gate_max_lines: 0 };
const failedLock = [
  ["a merge conflict", STD, (b) => patchState(b, (st) => { st.waves.at(-1).merge.conflicts = [{ lane_id: "L-9", task_id: "T-2", branch: "spec-ralph/x", files: ["src/app2.mjs"] }]; }), /merge had conflicts/],
  ["a protected file in the diff", STD, (b) => patchState(b, (st) => { st.protected_paths = ["src/app2.mjs"]; }), /protected files changed/],
  ["an approved protected edit", STD, (b) => patchState(b, (st) => { taskIn(st, "T-2").protected_edits = ["src/app2.mjs"]; }), /protected files changed/],
  ["a non-converged infra reproduction", STD, (b) => patchState(b, (st) => { taskIn(st, "T-2").repros = [{ id: "R-1", status: "unresolved", unresolved_kind: "infra" }]; }), /unresolved reproduction/],
  ["a STAKES-cited command-shape reproduction", STD, (b) => patchState(b, (st) => { taskIn(st, "T-2").repros = [{ id: "R-1", status: "unresolved", unresolved_kind: "command_shape", cites: "STAKES — \"data lost\"" }]; }), /unresolved reproduction/],
  ["a replan streak", { ...STD, replan_after: 1 }, (b) => patchState(b, (st) => { st.lanes.find((l) => l.task_id === "T-2").history.unshift({ attest: "PARTIAL", ts: "2000-01-01T00:00:00.000Z" }); }), /replan threshold/],
  ["an unavailable diff", STD, (b) => patchState(b, (st) => { st.waves.at(-1).base_sha = "0".repeat(40); }), /diff unavailable/],
  ["no verify lane", STD, (b) => patchState(b, (st) => { for (const g of st.gate_lanes) if (g.role === "verify") g.role = "discover"; }), /no verify lane/],
];
for (const [what, params, prep, why] of failedLock) {
  test(`P-4.2 a fix-only wave with ${what} gets an explicit full gate and persists no lock`, async () => {
    const { b, g2 } = await fixWave(params, { prep });
    assertFullNoLock(b, g2, why);
    assert.match(g2.gate_scope.why, /^fix-only wave: /);
  });
}

for (const policy of [{ light_gate_max_lines: 20 }, { review_policy: "reduced", review_boundary_interval: 5 }, { review_policy: "adaptive-v1", review_boundary_interval: 5 }]) {
  test(`P-4.2 ${JSON.stringify(policy)}: a feature wave after the last full gate keeps a later fix-only wave from locking`, async () => {
    const b = await build({ monotonic_gate: true, ...policy });
    await landWave(b, ["T-1"], 40);
    patchState(b, (st) => { if (st.review_policy !== "standard") st.review_boundary_interval = 1; });
    const g1 = await openGate(b);
    assert.equal(g1.gate_scope.scope, "full");
    await voteClean(g1);
    await d.call("record_wave_gate", { run_id: b.run.run_id });
    patchState(b, (st) => { st.review_boundary_interval = 5; });
    await landWave(b, ["T-2"], 10);
    const g2 = await openGate(b);
    assert.equal(g2.gate_scope.scope, "light", JSON.stringify(g2.gate_scope));
    assertNoLock(b, g2);
    await voteClean(g2);
    await d.call("record_wave_gate", { run_id: b.run.run_id });
    await landWave(b, ["T-3"], 10);
    asFix(b, "T-3");
    const g3 = await openGate(b);
    assertFullNoLock(b, g3, /no completed full gate since the last wave that landed a non-fix task/);
  });
}

test("P-4.2 adaptive-v1: an escalated empty fix-only wave gets its full gate and is never locked", async () => {
  const b = await build({ monotonic_gate: true, review_policy: "adaptive-v1", review_boundary_interval: 1 });
  await landWave(b, ["T-1"]);
  const g1 = await openGate(b);
  await voteClean(g1);
  await d.call("record_wave_gate", { run_id: b.run.run_id });
  await emptyWave(b, "T-2");
  asFix(b, "T-2");
  patchState(b, (st) => { taskIn(st, "T-2").repros = [{ id: "R-1", status: "unresolved", unresolved_kind: "command_shape", converged_note_id: "N-1" }]; });
  const g2 = await openGate(b);
  assertFullNoLock(b, g2, /^adaptive-v1: review left unresolved executable evidence$/);
});

for (const policy of [{ light_gate_max_lines: 0 }, { review_policy: "reduced", review_boundary_interval: 1 }]) {
  test(`P-4.2 ${JSON.stringify(policy)}: an empty fix-only wave gets no review and no lock`, async () => {
    const b = await build({ monotonic_gate: true, ...policy });
    await landWave(b, ["T-1"]);
    const g1 = await openGate(b);
    await voteClean(g1);
    await d.call("record_wave_gate", { run_id: b.run.run_id });
    await emptyWave(b, "T-2");
    asFix(b, "T-2");
    const g2 = await openGate(b);
    assert.equal(g2.gate_scope.scope, "none", JSON.stringify(g2.gate_scope));
    assert.equal(g2.no_review, true);
    assertNoLock(b, g2);
  });
}

const mixed = [
  ["routed feature and fix tasks", async (b) => { await landWave(b, ["T-2", "T-3"], 5); asFix(b, "T-2"); }],
  ["a routed fix task and a merged retried feature lane", async (b) => {
    await landWave(b, ["T-2"], 10);
    asFix(b, "T-2");
    patchState(b, (st) => { st.waves.at(-1).merge.merged.push(st.lanes.find((l) => l.task_id === "T-1").id); });
  }],
  ["an empty task union", async (b) => {
    await landWave(b, ["T-2"], 10);
    patchState(b, (st) => { const w = st.waves.at(-1); w.task_ids = []; w.merge.merged = []; });
  }],
];
for (const [what, wave2] of mixed) {
  test(`P-4.2 a wave with ${what} after a full gate is not locked`, async () => {
    const b = await build({ monotonic_gate: true, light_gate_max_lines: 20 });
    await landWave(b, ["T-1"]);
    const g1 = await openGate(b);
    await voteClean(g1);
    await d.call("record_wave_gate", { run_id: b.run.run_id });
    await wave2(b);
    const g2 = await openGate(b);
    assert.equal(g2.gate_scope.scope, "light", JSON.stringify(g2.gate_scope));
    assertNoLock(b, g2);
    assert.ok(g2.gate_lanes.every((l) => !/fix-only verification/.test(l.prompt_skeleton)));
  });
}

test("P-4.2 a feature-only wave after a full gate is not locked and a fresh coverage MAJOR holds it", async () => {
  const { b, g2 } = await fixWave({ light_gate_max_lines: 20 }, { lines: 10, fix: false });
  assert.equal(g2.gate_scope.scope, "light");
  assertNoLock(b, g2);
  await voteClean(g2);
  const cov = await addFinding(g2.gate_run_id, { severity: "MAJOR", coverage: true, ...CLAIM });
  const g = computeGate(gateState(b));
  assert.ok(g.unadjudicated_must_fix.some((x) => x.startsWith(cov.id)), JSON.stringify(g.unadjudicated_must_fix));
  assert.ok(!(g.capped_non_blocking ?? []).some((x) => x.id === cov.id));
  const rec = await d.call("record_wave_gate", { run_id: b.run.run_id });
  assert.equal(rec.gate, "HELD");
});

test("P-1.1 create_impl_run refuses a non-boolean monotonic_gate", async () => {
  const b = await build();
  for (const bad of ["yes", 1, null])
    assert.match(await refused(tools.create_impl_run.run({ ...b.call, monotonic_gate: bad })), /monotonic_gate must be a boolean/);
});

test("P-1.1 monotonic_gate: true is echoed, copied onto the gate run and kept on resume", async () => {
  const b = await build({ monotonic_gate: true, light_gate_max_lines: 0 });
  assert.equal(b.run.monotonic_gate, true);
  assert.equal(b.state().monotonic_gate, true);
  assert.equal(d.call("impl_status", { run_id: b.run.run_id }).monotonic_gate, true);
  const resumed = await tools.create_impl_run.run({ ...b.call, monotonic_gate: false });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.monotonic_gate, true);
  assert.equal(b.state().monotonic_gate, true);
  await landWave(b, ["T-1"]);
  await openGate(b);
  assert.equal(gateState(b).monotonic_gate, true);
});

test("P-1.1 a build without monotonic_gate, or with false, omits the flag and records adopted as before", async () => {
  for (const extra of [{}, { monotonic_gate: false }]) {
    const b = await build({ light_gate_max_lines: 0, ...extra });
    for (const out of [b.run, b.state(), d.call("impl_status", { run_id: b.run.run_id })]) assert.equal(Object.hasOwn(out, "monotonic_gate"), false);
    const resumed = await tools.create_impl_run.run({ ...b.call, monotonic_gate: true });
    assert.equal(Object.hasOwn(resumed, "monotonic_gate"), false);
    assert.equal(Object.hasOwn(b.state(), "monotonic_gate"), false);
    await landWave(b, ["T-1"]);
    const g1 = await openGate(b);
    assert.equal(Object.hasOwn(gateState(b), "monotonic_gate"), false);
    await voteClean(g1);
    const major = await addFinding(g1.gate_run_id, { severity: "MAJOR", coverage: true, ...CLAIM });
    await adopt(g1.gate_run_id, major.id);
    const minor = await addFinding(g1.gate_run_id, { severity: "MINOR", description: "src/app1.mjs:2 a log line is noisy" });
    await adopt(g1.gate_run_id, minor.id);
    await d.call("record_wave_gate", { run_id: b.run.run_id });
    const gs = gateState(b);
    const raw = gs.findings.filter((f) => !f.merged_into && (f.severity === "CRITICAL" || f.severity === "MAJOR") && f.disposition === "ADOPTED").map((f) => f.id);
    const gate = b.state().waves.at(-1).gate;
    assert.deepEqual(gate.adopted, raw);
    assert.deepEqual(gate.adopted, [major.id]);
    assert.equal(Object.hasOwn(gate, "capped_settled"), false);
    assert.ok(gs.findings.every((f) => !Object.hasOwn(f, "capped_settled")));
    assert.equal(Object.hasOwn(gs, "fix_lock_cycles"), false);
  }
});

test("P-5.1 the locked wave's verify prompt carries FIX_ONLY_SCOPE and diff_scope; full and escalated gates do not", async () => {
  const { b, g1, g2 } = await fixWave({ light_gate_max_lines: 0 });
  assertLocked(b, g2);
  const verify = g2.gate_lanes.find((l) => l.role === "verify").prompt_skeleton;
  assert.match(verify, /Scope of this cycle: fix-only verification \(scope lock\)/);
  assert.match(verify, /diff_scope: "IN-DIFF"/);
  assert.match(verify, /diff_scope: "OUTSIDE-DIFF"/);
  assert.match(verify, /test_hardening: true/);
  for (const l of g1.gate_lanes) assert.doesNotMatch(l.prompt_skeleton, /fix-only verification/, l.lane);
  const again = await openGate(b);
  assert.equal(again.idempotent, true);
  assert.match(again.gate_lanes.find((l) => l.role === "verify").prompt_skeleton, /Scope of this cycle: fix-only verification \(scope lock\)/);
  const esc = await fixWave(STD, { prep: (b) => patchState(b, (st) => { taskIn(st, "T-2").repros = [{ id: "R-1", status: "unresolved", unresolved_kind: "infra" }]; }) });
  assertFullNoLock(esc.b, esc.g2);
  assert.ok(esc.g2.gate_lanes.some((l) => l.role === "discover"));
  for (const l of esc.g2.gate_lanes) assert.doesNotMatch(l.prompt_skeleton, /fix-only verification/, l.lane);
});

test("P-5.3 on the locked cycle a new coverage MAJOR is capped fix_lock and the wave gate records OPEN without a task", async () => {
  const { b, g2 } = await fixWave({ light_gate_max_lines: 0 });
  assertLocked(b, g2);
  await voteClean(g2);
  const cov = await addFinding(g2.gate_run_id, { severity: "MAJOR", coverage: true, ...CLAIM });
  const g = computeGate(gateState(b));
  assert.equal(g.fix_lock_cycle, true);
  assert.ok(g.capped_non_blocking.some((x) => x.id === cov.id && x.capped_reason === "fix_lock"), JSON.stringify(g.capped_non_blocking));
  const rec = await d.call("record_wave_gate", { run_id: b.run.run_id });
  assert.equal(rec.gate, "OPEN", JSON.stringify(rec.reasons));
  assert.deepEqual(rec.new_tasks, []);
  assert.deepEqual(rec.adopted, []);
});

test("P-6.1 record_wave_gate settles capped findings, they survive reload and a later full gate, and an earlier feature MAJOR linked in either way unsettles them", async () => {
  const { b, g2 } = await fixWave({ light_gate_max_lines: 0 });
  assertLocked(b, g2);
  const gateId = g2.gate_run_id;
  await voteClean(g2);
  const open = await addFinding(gateId, { severity: "MAJOR", coverage: true, ...CLAIM, description: "src/app2.mjs:3 the retry count is not pinned" });
  const adopted = await addFinding(gateId, { severity: "MAJOR", coverage: true, ...NEW_SCOPE, description: "src/app2.mjs:4 the backoff is not pinned" });
  await d.call("approve_review_scope", { run_id: gateId, finding_id: adopted.id, evidence: "operator: a backoff test is in scope" });
  await adopt(gateId, adopted.id);
  const rec = await d.call("record_wave_gate", { run_id: b.run.run_id });
  assert.equal(rec.gate, "OPEN", JSON.stringify(rec.reasons));
  assert.deepEqual(rec.new_tasks, []);
  assert.deepEqual(rec.adopted, []);
  const gate2 = b.state().waves.at(-1).gate;
  assert.deepEqual(gate2.adopted, []);
  assert.deepEqual([...gate2.capped_settled].sort(), [open.id, adopted.id].sort());
  assert.ok(gate2.discretionary.some((x) => x.finding_id === adopted.id), JSON.stringify(gate2.discretionary));
  const gs = gateState(b);
  for (const id of [open.id, adopted.id]) {
    const f = gs.findings.find((x) => x.id === id);
    assert.equal(f.capped_settled.cycle, 2, id);
    assert.equal(f.capped_settled.wave, 2, id);
    assert.equal(f.capped_settled.reason, "fix_lock", id);
    assert.equal(typeof f.capped_settled.settled_at, "string", id);
    assert.ok(f.capped_settled.settled_report_keys.length >= 1, id);
    assert.ok(f.capped_settled.settled_report_keys.every((k) => k.startsWith("2:")), id);
  }
  assert.equal(gs.findings.find((x) => x.id === open.id).disposition, null);
  assert.equal(gs.findings.find((x) => x.id === adopted.id).disposition, "ADOPTED");
  const reloaded = d.call("gate_status", { run_id: gateId });
  for (const id of [open.id, adopted.id]) assert.ok(reloaded.capped_non_blocking.some((x) => x.id === id), id);

  await landWave(b, ["T-3"]);
  const g3 = await openGate(b);
  assertFullNoLock(b, g3, /light gate disabled/);
  await voteClean(g3);
  await d.call("ledger_add", { run_id: gateId, severity: "MINOR", lane: "claude-blind", duplicate_of: open.id, description: "src/app2.mjs:3 the retry count is still unpinned", evidence: await receipt(gateId, open.id) });
  const g3gate = computeGate(gateState(b));
  for (const id of [open.id, adopted.id]) assert.ok(g3gate.capped_non_blocking.some((x) => x.id === id && x.capped_reason === "fix_lock"), id);
  assert.ok(!g3gate.unadjudicated_must_fix.some((x) => x.startsWith(open.id)));
  const rec3 = await d.call("record_wave_gate", { run_id: b.run.run_id });
  assert.equal(rec3.gate, "OPEN", JSON.stringify(rec3.reasons));
  assert.deepEqual(rec3.adopted, []);

  const intoSettled = await addFinding(gateId, { severity: "MAJOR", coverage: true, ...CLAIM, cycle_added: 1, description: "src/app1.mjs:1 the feature's count is not pinned" });
  const settledInto = await addFinding(gateId, { severity: "MAJOR", coverage: true, ...CLAIM, cycle_added: 1, lane: "claude-blind", description: "src/app1.mjs:2 the feature's backoff is not pinned" });
  await d.call("link_duplicate", { run_id: gateId, finding_id: intoSettled.id, duplicate_of: open.id, evidence: await receipt(gateId, intoSettled.id) });
  await d.call("link_duplicate", { run_id: gateId, finding_id: adopted.id, duplicate_of: settledInto.id, force: true, evidence: await receipt(gateId, adopted.id) });
  const linked = d.call("gate_status", { run_id: gateId });
  assert.equal(linked.gate, "HELD");
  for (const id of [open.id, settledInto.id]) assert.ok(!(linked.capped_non_blocking ?? []).some((x) => x.id === id), id);
  assert.ok(linked.unadjudicated_must_fix.some((x) => x.startsWith(open.id)), JSON.stringify(linked.unadjudicated_must_fix));
  assert.ok(computeGate(gateState(b)).unresolved_must_fix.some((x) => x.startsWith(settledInto.id)), JSON.stringify(computeGate(gateState(b)).unresolved_must_fix));
});

test("P-6.1 on a monotonic build adopted lists ADOPTED must-fix defects only, never a capped ADOPTED MAJOR, and settles nothing blocking", async () => {
  const { b, g2 } = await fixWave({ light_gate_max_lines: 0 });
  assertLocked(b, g2);
  const gateId = g2.gate_run_id;
  await voteClean(g2);
  const capped = await addFinding(gateId, { severity: "MAJOR", coverage: true, ...CLAIM, description: "src/app2.mjs:4 the backoff is not pinned" });
  await adopt(gateId, capped.id);
  const blocking = await addFinding(gateId, { severity: "MAJOR", scope: "in_diff", ...CLAIM, description: "src/app2.mjs:5 the fix drops the change" });
  await adopt(gateId, blocking.id);
  const rec = await d.call("record_wave_gate", { run_id: b.run.run_id });
  assert.equal(rec.gate, "HELD");
  assert.deepEqual(rec.adopted, [blocking.id]);
  assert.equal(rec.new_tasks.length, 1);
  assert.ok(taskIn(b.state(), rec.new_tasks[0]).finding_id === blocking.id || (taskIn(b.state(), rec.new_tasks[0]).finding_ids ?? []).includes(blocking.id));
  const gate = b.state().waves.at(-1).gate;
  assert.deepEqual(gate.adopted, [blocking.id]);
  assert.deepEqual(gate.capped_settled, [capped.id]);
  const gs = gateState(b);
  assert.equal(gs.findings.find((x) => x.id === blocking.id).capped_settled, undefined);
  assert.equal(gs.findings.find((x) => x.id === capped.id).disposition, "ADOPTED");
});

async function runFixLane(b, task) {
  const lane = await d.call("assign_lane_iteration", { run_id: b.run.run_id, task_id: task });
  const env = { ...process.env, SPEC_RALPH_EXECUTOR_CMD: "seq 1 45 > src/app1.mjs && git add -A && git commit -qm fix" };
  delete env.NODE_TEST_CONTEXT;
  const ran = spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", timeout: 120000, env });
  assert.equal(ran.status, 0, ran.stderr);
  const dep = await tools.start_deployment.run({ run_id: b.run.run_id, lane_id: lane.lane_id });
  try {
    const got = await tools.run_claim_check.run({ run_id: b.run.run_id, deployment_id: dep.deployment_id, claim: task, service: "web", argv: RECEIPT.argv, expected: RECEIPT.line, observation: "the fix holds", level: "unit" });
    assert.equal(got.outcome, "verified", JSON.stringify(got));
  } finally {
    await tools.stop_deployment.run({ run_id: b.run.run_id, deployment_id: dep.deployment_id });
  }
  const rec = await d.call("record_lane_iteration", { run_id: b.run.run_id, lane_id: lane.lane_id });
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  await d.attest(b.run, lane.lane_id, task);
}

async function finalFixWave(params) {
  const b = await build({ monotonic_gate: true, review_boundary_interval: 5, ...params });
  await landWave(b, ["T-1", "T-2", "T-3"]);
  const g1 = await openGate(b);
  assert.equal(g1.gate_scope.scope, "full", JSON.stringify(g1.gate_scope));
  const gateId = g1.gate_run_id;
  await voteClean(g1);
  const reporter = g1.gate_lanes.find((l) => l.role !== "verify").lane;
  const defect = await addFinding(gateId, { severity: "MAJOR", lane: reporter, ...CLAIM, description: "src/app1.mjs:1 the sync drops the change" });
  const defectReceipt = await receipt(gateId, defect.id);
  await d.call("adjudicate", { run_id: gateId, finding_id: defect.id, disposition: "ADOPTED", evidence: defectReceipt });
  const rec1 = await d.call("record_wave_gate", { run_id: b.run.run_id });
  assert.equal(rec1.gate, "HELD", JSON.stringify(rec1.reasons));
  assert.deepEqual(rec1.adopted, [defect.id]);
  assert.equal(rec1.new_tasks.length, 1);
  const fixTask = rec1.new_tasks[0];
  assert.equal(taskIn(b.state(), fixTask).source, "gate-finding");
  await route(b, fixTask);
  await runFixLane(b, fixTask);
  await d.merge(b.run);
  assert.ok(b.state().tasks.every((t) => t.status === "done"), JSON.stringify(b.state().tasks.map((t) => [t.id, t.status])));
  const g2 = await openGate(b);
  return { b, gateId, defect, defectReceipt, fixTask, g2 };
}

for (const policy of ["reduced", "adaptive-v1"]) {
  test(`P-4.1 ${policy}: a real gate-finding task landed as the final wave gets the light lock, not the final-completion full gate, and the run closes complete`, async () => {
    const { b, gateId, defect, defectReceipt, fixTask, g2 } = await finalFixWave({ review_policy: policy });
    assertLocked(b, g2);
    assert.equal(gateState(b).gate_routing.closing, true);
    assert.deepEqual(g2.carried_findings.map((f) => [f.finding_id, f.task_id]), [[defect.id, fixTask]]);
    b.docker.setControl({ exec: [...execRules(CLAIMS), { when: "echo finding: ok", stdout: `${FIXED_LINE}\n` }] });
    const fixed = await receipt(gateId, defect.id, "contradicted", FIXED_LINE);
    await d.call("adjudicate", { run_id: gateId, finding_id: defect.id, disposition: "ADOPTED", force: true, cycle_fixed: g2.cycle, evidence: defectReceipt, note: `${fixTask} landed the fix` });
    await voteClean(g2);
    const verify = g2.gate_lanes.find((l) => l.role === "verify").lane;
    await d.call("attest", { run_id: gateId, lane: verify, attestations: [{ finding_id: defect.id, stance: "FIXED", evidence: fixed }] });
    const rec2 = await d.call("record_wave_gate", { run_id: b.run.run_id });
    assert.equal(rec2.gate, "OPEN", JSON.stringify(rec2.reasons));
    assert.deepEqual(rec2.new_tasks, []);
    assert.equal(b.state().waves.at(-1).gate_scope.fix_only, true);
    assert.deepEqual(d.call("impl_status", { run_id: b.run.run_id }).completion_blockers, []);
    const closed = await d.call("close_impl_run", { run_id: b.run.run_id, outcome: "complete" });
    assert.equal(closed.outcome, "complete", JSON.stringify(closed));
  });
}

test("P-6.1 on a runtime locked gate whose only open findings are capped, gate_status is OPEN and next_action hands off record_wave_gate, which records OPEN", async () => {
  const { b, g2 } = await fixWave({ light_gate_max_lines: 0 });
  assertLocked(b, g2);
  const gateId = g2.gate_run_id;
  assert.ok(gateState(b).runtime, "the gate run is a runtime run");
  await voteClean(g2);
  const capped = await addFinding(gateId, { severity: "MAJOR", coverage: true, ...CLAIM, description: "src/app2.mjs:3 the retry count is not pinned" });
  const status = d.call("gate_status", { run_id: gateId });
  assert.equal(status.gate, "OPEN", JSON.stringify(status.reasons));
  assert.ok(status.capped_non_blocking.some((x) => x.id === capped.id && x.capped_reason === "fix_lock"), JSON.stringify(status.capped_non_blocking));
  const next = d.call("next_action", { run_id: gateId });
  assert.equal(next.phase, "handoff", JSON.stringify(next));
  assert.equal(next.gate.gate, "OPEN", JSON.stringify(next.gate));
  assert.ok(!next.now.some((s) => s.tool === "adjudicate"), JSON.stringify(next.now));
  assert.equal(next.now.length, 1, JSON.stringify(next.now));
  const [handoff] = next.now;
  assert.equal(handoff.tool, "record_wave_gate");
  assert.deepEqual(handoff.args, { run_id: b.run.run_id });
  const rec = await d.call(handoff.tool, handoff.args);
  assert.equal(rec.gate, "OPEN", JSON.stringify(rec.reasons));
  assert.deepEqual(rec.new_tasks, []);
  assert.deepEqual(rec.adopted, []);
  assert.deepEqual(b.state().waves.at(-1).gate.capped_settled, [capped.id]);
});
