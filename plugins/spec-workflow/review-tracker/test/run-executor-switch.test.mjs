// set_run_executor: switch an open (paused) run's executor for new lanes. The live shapes (2026-12-16, agy quota out):
// iwc-microservices i-8385e652 paused with lanes 'checking' on agy, artist-studio i-b4fa6e0a with T-1 'returned' at the
// iteration cap. Both run agy:gemini-4-neon@high, attester codex, routing live, and must finish on claude + codex.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const RT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PATH_ENV = process.env.PATH || "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";

let serverCounter = 0;
async function loadServer(env, t) {
  const saved = {};
  for (const k of ["SPEC_ROUTING", ...Object.keys(env)]) saved[k] = process.env[k];
  delete process.env.SPEC_ROUTING;
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_REX = "0";
  const mod = await import(`../server/review-tracker.mjs?exec-switch=${++serverCounter}`);
  mod.setLegacyRules(true);
  return mod;
}

function git(dir, args) {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

const step = (n) => `${n}. Write file f${n}
   Depends on: none
   Files: \`src/f${n}.txt\`
   Builds on: \`app.mjs\`
   Acceptance condition: f${n} exists.
   Falsifying example: f${n} is missing.
`;

async function setup(t, { steps = 3, laneIterCap = 3, routing = "live", attesterModel } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "exec-switch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  git(repo, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(repo, "app.mjs"), "export const ok = true;\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-q", "-m", "base"]);
  const planPath = path.join(repo, ".claude", "specs", "switch.plan.md");
  fs.mkdirSync(path.dirname(planPath), { recursive: true });
  const ns = Array.from({ length: steps }, (_, i) => i + 1);
  fs.writeFileSync(planPath, `# Plan: switch
> Status: APPROVED by user on 2026-12-16

## Steps
${ns.map(step).join("\n")}
## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
${ns.map((n) => `| AC-${n} | ${n} | \`test -f src/f${n}.txt\` |`).join("\n")}

## Pins
${ns.map((n) => `- P-${n}.1 f${n} exists`).join("\n")}

## Verification
- \`test -f app.mjs\`
`);
  const { tools } = await loadServer({
    REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
    REVIEW_TRACKER_NO_FSYNC: "1",
    REVIEW_TRACKER_JEV_FAKE: "1",
    REVIEW_TRACKER_ROUTING_FAKE: JSON.stringify({ complexity: 0, capability: 0, deep: 0.05, stakes: 0.05, confidence: 0.9 }),
    SPEC_WORKFLOW_SETTINGS: path.join(root, "no-settings.json"),
  }, t);
  const createArgs = {
    plan_path: planPath, repo, path_env: PATH_ENV, routing, light_gate_max_lines: 0, lane_iter_cap: laneIterCap,
    executor: "agy", executor_model: "gemini-4-neon", executor_effort: "high", attester: "codex",
    ...(attesterModel ? { attester_model: attesterModel } : {}),
  };
  const created = await tools.create_impl_run.run(createArgs);
  const tracker = path.join(repo, ".spec-ralph", "tracker.json");
  const edit = (fn) => {
    const s = JSON.parse(fs.readFileSync(tracker, "utf8"));
    fn(s);
    fs.writeFileSync(tracker, JSON.stringify(s, null, 2));
  };
  const read = () => JSON.parse(fs.readFileSync(tracker, "utf8"));
  return { tools, repo, created, createArgs, run_id: created.run_id, edit, read };
}

// the executor's turn: a commit on the lane branch and a result.json with the checks' outcome
function finish(ctx, assigned, { n, pass }) {
  const { repo, created } = ctx;
  if (!fs.existsSync(assigned.worktree)) git(repo, ["worktree", "add", "-b", assigned.branch, assigned.worktree, assigned.start_from]);
  fs.mkdirSync(path.join(assigned.worktree, "src"), { recursive: true });
  const file = pass ? `src/f${n}.txt` : `src/wip${n}-${assigned.iteration}.txt`;
  fs.writeFileSync(path.join(assigned.worktree, file), `${assigned.lane_id} iter ${assigned.iteration}\n`);
  git(assigned.worktree, ["add", "."]);
  git(assigned.worktree, ["commit", "-q", "-m", `iter ${assigned.iteration}`]);
  const head = git(assigned.worktree, ["rev-parse", "HEAD"]);
  const base = git(assigned.worktree, ["rev-parse", "HEAD~1"]);
  fs.writeFileSync(path.join(assigned.out_dir, "result.json"), JSON.stringify({
    iter: assigned.iteration, base_sha: base, head_sha: head, diff_base: created.base_sha, executor_exit: 0, committed: true,
    all_passed: pass, checks: [{ ac: `AC-${n}`, cmd: `test -f src/f${n}.txt`, exit: pass ? 0 : 1, passed: pass }],
    changed_files: [file], test_files_changed: { added: [], modified: [], deleted: [] },
  }));
}

const lanerArg = (cmd, flag) => (cmd.match(new RegExp(`'?${flag}'?\\s+'?([^' ]+)'?`)) ?? [])[1] ?? null;

test("paused run: switch agy -> claude; old lanes keep agy settings, a reset 'checking' lane's task gets a claude lane from its branch", async (t) => {
  const ctx = await setup(t);
  const { tools, run_id } = ctx;
  await tools.route_wave.run({ run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }, { task_id: "T-3" }] });

  // T-1: one iteration on agy, attested NOT-FIXED -> lane 'checking' (AC-14 T-13 / T-19)
  const a1 = tools.assign_lane_iteration.run({ run_id, task_id: "T-1" });
  assert.equal(a1.execution.vendor, "agy");
  finish(ctx, a1, { n: 1, pass: true });
  await tools.record_lane_iteration.run({ run_id, lane_id: a1.lane_id, jev: false, jev_skip_reason: "fixture" });
  const att = tools.assign_lane_attest.run({ run_id, lane_id: a1.lane_id });
  assert.equal(att.attester, "codex");
  fs.writeFileSync(att.output_file, "ATTEST T-1: NOT-FIXED — f1 has the wrong content.\n");
  await tools.record_lane_attest.run({ run_id, lane_id: a1.lane_id });
  assert.equal(ctx.read().lanes.find((l) => l.id === a1.lane_id).status, "checking");

  // T-2: in flight on agy when the quota runs out
  const a2 = tools.assign_lane_iteration.run({ run_id, task_id: "T-2" });
  assert.equal(a2.execution.vendor, "agy");
  const agyModel = a2.execution.model;
  const agyEffort = a2.execution.effort;

  await tools.pause_impl_run.run({ run_id, reason: "agy quota 429" });

  // refused, nothing written: codex would attest its own work; bad effort; bad model id
  const before = fs.readFileSync(path.join(ctx.repo, ".spec-ralph", "tracker.json"), "utf8");
  assert.throws(() => tools.set_run_executor.run({ run_id, executor: "codex", reason: "x" }), /same vendor as executor codex/);
  assert.throws(() => tools.set_run_executor.run({ run_id, executor: "claude", executor_effort: "ludicrous", reason: "x" }), /executor_effort/);
  assert.throws(() => tools.set_run_executor.run({ run_id, executor: "claude", executor_model: "bad model", reason: "x" }), /executor_model must be a model id/);
  assert.throws(() => tools.set_run_executor.run({ run_id, executor: "muse", reason: "x" }), /executor must be one of/);
  assert.throws(() => tools.set_run_executor.run({ run_id, executor: "claude" }), /reason/);
  assert.throws(() => tools.set_run_executor.run({ run_id, executor: "claude", executor_advisor_model: "x-1", attester: "claude", reason: "x" }), /same vendor/);
  assert.equal(fs.readFileSync(path.join(ctx.repo, ".spec-ralph", "tracker.json"), "utf8"), before, "a refusal writes nothing");

  // the switch itself works on a paused run
  const sw = tools.set_run_executor.run({ run_id, executor: "claude", reason: "agy quota out until 12-19", by: "Sid" });
  assert.equal(sw.changed, true);
  assert.equal(sw.change.from.executor, "agy");
  assert.equal(sw.change.from.executor_model, "gemini-4-neon");
  assert.equal(sw.change.to.executor, "claude");
  assert.notEqual(sw.change.to.executor_model, "gemini-4-neon", "no model carried across vendors");
  assert.equal(sw.change.to.attester, "codex");
  assert.equal(sw.change.by, "Sid");
  assert.deepEqual(sw.change.pinned_lanes.sort(), [a1.lane_id, a2.lane_id].sort());
  assert.deepEqual(sw.old_executor_lanes.map((l) => l.lane_id).sort(), [a1.lane_id, a2.lane_id].sort());
  assert.ok(sw.paused, "the answer says the run is still paused");
  assert.match(sw.note, /reset_lane/);
  // same settings again: nothing changes
  const again = tools.set_run_executor.run({ run_id, executor: "claude", reason: "again" });
  assert.equal(again.changed, false);
  assert.equal(ctx.read().executor_changes.length, 1);
  // still paused: assignment refused
  assert.throws(() => tools.assign_lane_iteration.run({ run_id, task_id: "T-3" }), /paused/);

  // reset the 'checking' lane (allowed while paused), unpause, assign: a new claude lane from the old lane's branch
  const reset = await tools.reset_lane.run({ run_id, lane_id: a1.lane_id });
  assert.equal(reset.status, "returned");
  await tools.unpause_impl_run.run({ run_id });
  const b1 = tools.assign_lane_iteration.run({ run_id, task_id: "T-1" });
  assert.notEqual(b1.lane_id, a1.lane_id);
  assert.equal(b1.start_from, a1.branch, "the new lane continues from the retired lane's branch");
  assert.equal(b1.execution.vendor, "claude");
  assert.equal(lanerArg(b1.command, "--executor-lane"), "claude");
  assert.match(b1.command, /claude-companion\.mjs/);
  assert.doesNotMatch(b1.command, /gemini/);

  // T-3 never had a lane: claude
  const b3 = tools.assign_lane_iteration.run({ run_id, task_id: "T-3" });
  assert.equal(b3.execution.vendor, "claude");

  // T-2's lane (created on agy) finishes failing and runs its next iteration on agy with its own settings
  finish(ctx, a2, { n: 2, pass: false });
  await tools.record_lane_iteration.run({ run_id, lane_id: a2.lane_id, jev: false, jev_skip_reason: "fixture" });
  const a2b = tools.assign_lane_iteration.run({ run_id, task_id: "T-2" });
  assert.equal(a2b.lane_id, a2.lane_id);
  assert.equal(a2b.execution.vendor, "agy");
  assert.equal(a2b.execution.model, agyModel, "old lane keeps its model, not model_defaults.agy");
  assert.equal(a2b.execution.effort, agyEffort);

  // the board and the report show each lane's real executor and the change
  const st = tools.impl_status.run({ run_id });
  assert.equal(st.executor_settings.executor, "claude");
  assert.equal(st.executor_changes.length, 1);
  const byId = Object.fromEntries(st.lanes.map((l) => [l.id, l]));
  assert.equal(byId[a1.lane_id].executor, "agy");
  assert.equal(byId[a2.lane_id].executor_pinned.executor_model, "gemini-4-neon");
  assert.equal(byId[b1.lane_id].executor, "claude");
  assert.equal(byId[b1.lane_id].executor_pinned, undefined);

  // the attester pairs as before: codex for a claude lane
  finish(ctx, b1, { n: 1, pass: true });
  await tools.record_lane_iteration.run({ run_id, lane_id: b1.lane_id, jev: false, jev_skip_reason: "fixture" });
  assert.equal(tools.assign_lane_attest.run({ run_id, lane_id: b1.lane_id }).attester, "codex");

  const closed = await tools.close_impl_run.run({ run_id, outcome: "aborted", reason: "test over" });
  const report = fs.readFileSync(closed.report ?? path.join(ctx.repo, ".spec-ralph", "report.md"), "utf8");
  assert.match(report, /## Executors/);
  assert.match(report, /agy \(gemini-4-neon\) -> claude/);
  assert.match(report, new RegExp(`\\| ${b1.lane_id} \\| T-1 \\| claude \\|`));
  assert.match(report, new RegExp(`\\| ${a1.lane_id} \\| T-1 \\| agy \\|`));
  assert.throws(() => tools.set_run_executor.run({ run_id, executor: "codex", attester: "claude", reason: "closed" }));
});

test("a task returned at lane_iter_cap gets a new lane on the new executor (artist-studio T-1)", async (t) => {
  // the 4K run's shape: attester codex with an explicit model
  const ctx = await setup(t, { steps: 1, laneIterCap: 1, attesterModel: "gpt-6.2-sol" });
  const { tools, run_id } = ctx;
  await tools.route_wave.run({ run_id, candidates: [{ task_id: "T-1" }] });
  const a1 = tools.assign_lane_iteration.run({ run_id, task_id: "T-1" });
  finish(ctx, a1, { n: 1, pass: false });
  await tools.record_lane_iteration.run({ run_id, lane_id: a1.lane_id, jev: false, jev_skip_reason: "fixture" });
  const s = ctx.read();
  assert.equal(s.lanes[0].status, "returned");
  assert.equal(s.tasks[0].status, "returned");

  // switch to codex: the attester must move off codex in the same call
  const sw = tools.set_run_executor.run({ run_id, executor: "codex", attester: "claude", reason: "agy quota" });
  assert.equal(sw.change.from.attester_model, "gpt-6.2-sol");
  assert.equal(sw.change.to.attester, "claude");
  assert.equal(sw.change.to.attester_model, null, "attester model not carried across vendors");
  assert.deepEqual(sw.old_executor_lanes, [], "a returned lane is not active");
  assert.equal(sw.change.to.executor_advisor_model, null, "no advisor for a codex executor");

  // a resume with the original arguments (executor agy) keeps the switched settings
  const resumed = await tools.create_impl_run.run(ctx.createArgs);
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.executor, "codex");
  assert.equal(resumed.attester, "claude");
  assert.equal(resumed.executor_changes.length, 1);

  const b1 = tools.assign_lane_iteration.run({ run_id, task_id: "T-1" });
  assert.notEqual(b1.lane_id, a1.lane_id);
  assert.equal(b1.execution.vendor, "codex");
  assert.equal(b1.start_from, a1.branch);
  assert.match(b1.command, /codex-companion\.mjs/);
  finish(ctx, b1, { n: 1, pass: true });
  await tools.record_lane_iteration.run({ run_id, lane_id: b1.lane_id, jev: false, jev_skip_reason: "fixture" });
  const att = tools.assign_lane_attest.run({ run_id, lane_id: b1.lane_id });
  assert.equal(att.attester, "claude");
  assert.match(att.command, /claude-companion\.mjs/);
});

test("effort cap and routing menu follow the new executor; a menu without its tier list is refused", async (t) => {
  const ctx = await setup(t, { steps: 2 });
  const { tools, run_id } = ctx;
  // a menu that cannot route claude refuses the switch to claude
  ctx.edit((s) => { delete s.routing.menu.claude; });
  assert.throws(() => tools.set_run_executor.run({ run_id, executor: "claude", reason: "x" }), /routing menu.*claude/);
  ctx.edit((s) => { s.routing.menu.claude = s.routing.menu.codex; s.routing.cap_executor_effort = true; });

  const sw = tools.set_run_executor.run({ run_id, executor: "claude", executor_effort: "low", reason: "cheap claude" });
  assert.equal(sw.change.to.executor_effort, "low");
  await tools.route_wave.run({ run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  const a = tools.assign_lane_iteration.run({ run_id, task_id: "T-1" });
  assert.equal(a.execution.vendor, "claude");
  assert.equal(a.execution.effort, "low", "the cap is the new executor_effort");

  // routing off: the same switch rules hold
  ctx.edit((s) => { s.routing.mode = "off"; });
  const b = tools.assign_lane_iteration.run({ run_id, task_id: "T-2" });
  assert.equal(b.execution.vendor, "claude");
  assert.equal(b.execution.effort, "low");
});

// slack-relay i-e138a454 (2026-12-17): L-1 was running on agy, reset_lane left it 'interrupted', set_run_executor moved the
// run to claude, and L-1 stayed pinned to agy: a second reset_lane kept it 'interrupted' and assign_lane_iteration would
// re-dispatch it on agy. repin_lanes moves every lane with nothing in flight ('interrupted', 'checking') to the run's
// current executor, also when the settings themselves do not change; a running lane keeps its executor.
test("repin_lanes moves an interrupted lane to the run's current executor; a running lane keeps its own", async (t) => {
  const ctx = await setup(t);
  const { tools, run_id } = ctx;
  await tools.route_wave.run({ run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  const a1 = tools.assign_lane_iteration.run({ run_id, task_id: "T-1" });
  const a2 = tools.assign_lane_iteration.run({ run_id, task_id: "T-2" });
  assert.equal(a1.execution.vendor, "agy");
  const reset = await tools.reset_lane.run({ run_id, lane_id: a1.lane_id });
  assert.equal(reset.status, "interrupted");

  const sw = tools.set_run_executor.run({ run_id, executor: "claude", reason: "operator: don't use agy" });
  assert.equal(sw.changed, true);
  assert.ok(sw.change.pinned_lanes.includes(a1.lane_id));
  assert.match(sw.note, /repin_lanes/, "the note names the option for a lane with nothing in flight");

  // same settings, repin only
  const re = tools.set_run_executor.run({ run_id, executor: "claude", reason: "move L-1 off agy", repin_lanes: true });
  assert.deepEqual(re.repinned_lanes.map((l) => l.lane_id), [a1.lane_id]);
  assert.equal(re.repinned_lanes[0].from.executor, "agy");
  const st = ctx.read();
  const l1 = st.lanes.find((l) => l.id === a1.lane_id);
  const l2 = st.lanes.find((l) => l.id === a2.lane_id);
  assert.equal(l1.executor, "claude");
  assert.equal(l1.executor_pinned, undefined);
  assert.equal(l1.executor_repins.length, 1);
  assert.equal(l1.executor_repins[0].from.executor, "agy");
  assert.equal(l2.executor, "agy", "a running lane is not moved");
  assert.ok(l2.executor_pinned);
  assert.deepEqual(st.executor_changes.at(-1).repinned_lanes, [a1.lane_id]);

  // the interrupted iteration is re-dispatched in the same lane, on claude
  const b1 = tools.assign_lane_iteration.run({ run_id, task_id: "T-1" });
  assert.equal(b1.lane_id, a1.lane_id);
  assert.equal(b1.execution.vendor, "claude");
  assert.equal(lanerArg(b1.command, "--executor-lane"), "claude");
  assert.doesNotMatch(b1.command, /gemini/);
});

test("repin_lanes moves a 'checking' lane in place: its next iteration runs, records and is attested on the new executor", async (t) => {
  const ctx = await setup(t);
  const { tools, run_id } = ctx;
  await tools.route_wave.run({ run_id, candidates: [{ task_id: "T-1" }] });
  const a1 = tools.assign_lane_iteration.run({ run_id, task_id: "T-1" });
  assert.equal(a1.execution.vendor, "agy");
  finish(ctx, a1, { n: 1, pass: true });
  await tools.record_lane_iteration.run({ run_id, lane_id: a1.lane_id, jev: false, jev_skip_reason: "fixture" });
  const att = tools.assign_lane_attest.run({ run_id, lane_id: a1.lane_id });
  fs.writeFileSync(att.output_file, "ATTEST T-1: NOT-FIXED — f1 has the wrong content.\n");
  await tools.record_lane_attest.run({ run_id, lane_id: a1.lane_id });
  const rowsBefore = ctx.read().lanes.find((l) => l.id === a1.lane_id).history.length;

  const sw = tools.set_run_executor.run({ run_id, executor: "claude", reason: "agy quota out", repin_lanes: true });
  assert.equal(sw.changed, true);
  assert.deepEqual(sw.repinned_lanes.map((l) => l.lane_id), [a1.lane_id]);
  assert.deepEqual(sw.change.pinned_lanes, [], "a moved lane is not also listed as keeping its executor");
  assert.deepEqual(sw.change.repinned_lanes, [a1.lane_id]);
  const moved = ctx.read().lanes.find((l) => l.id === a1.lane_id);
  assert.equal(moved.history.length, rowsBefore, "no history row is added");
  assert.equal(moved.executor_repins[0].after_iterations, 1);

  const b1 = tools.assign_lane_iteration.run({ run_id, task_id: "T-1" });
  assert.equal(b1.lane_id, a1.lane_id);
  assert.equal(b1.iteration, 2);
  assert.equal(b1.execution.vendor, "claude");
  finish(ctx, b1, { n: 1, pass: true });
  const rec = await tools.record_lane_iteration.run({ run_id, lane_id: b1.lane_id, jev: false, jev_skip_reason: "fixture" });
  assert.equal(rec.all_passed, true);
  const att2 = tools.assign_lane_attest.run({ run_id, lane_id: b1.lane_id });
  assert.equal(att2.attester, "codex");
  fs.writeFileSync(att2.output_file, "ATTEST T-1: FIXED — f1 is right now.\n");
  const done = await tools.record_lane_attest.run({ run_id, lane_id: b1.lane_id });
  assert.equal(done.stance, "FIXED");
  const closed = await tools.close_impl_run.run({ run_id, outcome: "aborted", reason: "test over" });
  const report = fs.readFileSync(closed.report ?? path.join(ctx.repo, ".spec-ralph", "report.md"), "utf8");
  assert.match(report, new RegExp(`\\| ${a1.lane_id} \\| T-1 \\| claude \\| run settings; ran agy for its first 1 iteration\\(s\\)`));
});
