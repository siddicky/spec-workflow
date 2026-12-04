// AC-14 (model-routing plan, step 12): the integrated scenario. One fixture repo and a two-step plan, built twice under
// old rules with the scripted executor (SPEC_RALPH_EXECUTOR_CMD) and scripted attester and gate outputs: once with
// `routing: "off"`, once with `routing: "live"`. Operator ruling 2026-12-04: vendor is fixed per run (step 6's per-task
// vendor map is waived), so the live build's `executor_vendor` is a scalar — "run", the run's fixed executor — not a
// per-tier map. `validateMenu` takes the map shape only (a literal scalar string is refused by design, IC-3), so the
// scalar is encoded as the same vendor in every tier; `pickVendor` then returns the run's executor for every decision.
// The fake answers (0, 0) for task 1's first assignment and (4, 4) for task 2's, so the two executor decisions route at
// `quick` and `high` (the plan's cuts: demand 0 and 1.0 against cut_standard 0.30 and cut_high 0.65). Both builds reach
// `close_impl_run` `complete`. Run it through `node test/routing-pins.mjs AC-14`; expected values are the plan's
// P-14.1 to P-14.3 and P-1.1's menu, written out here, never read from the router or the menu file.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake, startLog } from "./routing-fixtures.mjs";
import { git, write, read, makePlan } from "./routing-ac-flow.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.join(HERE, "..");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac14-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
resetRouting();
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
delete process.env.REX_SESSION;
process.env.REVIEW_TRACKER_REX = "0";
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(RT, "companions");
const { tools, setLegacyRules } = await import(path.join(RT, "server", "review-tracker.mjs"));
setLegacyRules(true);
const call = (name, args) => tools[name].run(args);

// ---- the fixture: one repo, one two-step plan, shared by both builds

const repo = path.join(root, "fixture", "repo");
fs.mkdirSync(repo, { recursive: true });
git(repo, "init", "-q", "-b", "main");
git(repo, "config", "user.email", "fixture@localhost");
git(repo, "config", "user.name", "fixture");
write(path.join(repo, "README.md"), "base");
write(path.join(repo, ".gitignore"), ".spec-ralph/\n");
git(repo, "add", ".");
git(repo, "commit", "-qm", "base");
const planFile = path.join(root, "fixture", "integrated.plan.md");
write(planFile, makePlan({
  slug: "integrated",
  steps: [
    { files: "src/a.mjs", check: "test -f README.md", title: "Add a" },
    { files: "src/b.mjs", check: "test -f README.md", title: "Add b" },
  ],
}));

// The menu of plan P-1.1, written out, with the scalar executor_vendor of the operator ruling: "run" (the run's fixed
// executor) in every tier.
const MENU = {
  claude: [
    { tier: "quick", model: "claude-haiku-5-5", effort: "high" },
    { tier: "standard", model: "claude-sonnet-5-5", effort: "high" },
    { tier: "high", model: "claude-opus-5-5", effort: "medium" },
  ],
  codex: [
    { tier: "quick", model: "gpt-6.2-sol", effort: "low" },
    { tier: "standard", model: "gpt-6.2-sol", effort: "medium" },
    { tier: "high", model: "gpt-6.2-sol", effort: "high" },
  ],
  executor_vendor: { quick: "run", standard: "run", high: "run" },
};

const runCmd = (command, executor = "true") => {
  const env = { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor };
  delete env.NODE_TEST_CONTEXT;
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env });
  assert.equal(ran.status, 0, ran.stderr);
};

// one task of a wave: the scripted executor runs the lane command, the attester's output is scripted FIXED
const runTask = async (run, id, executor) => {
  const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: id });
  runCmd(lane.command, executor);
  await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  write(at.output_file, `ATTEST ${id}: FIXED — checked the diff and ran it\n`);
  await call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  return { lane, at };
};

// one wave: both tasks iterated and attested, merged, then the gate cycle returned on scripted SHIP outputs and recorded
const drive = async (run) => {
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  setFake({ complexity: 0, capability: 0 }); // task 1's first assignment answers (0, 0)
  const one = await runTask(run, "T-1", "mkdir -p src && printf 'fn a\\n' > src/a.mjs");
  setFake({ complexity: 4, capability: 4 }); // task 2's answers (4, 4)
  const two = await runTask(run, "T-2", "mkdir -p src && printf 'fn b\\n' > src/b.mjs");
  const m = await call("assign_wave_merge", { run_id: run.run_id });
  runCmd(m.command);
  await call("record_wave_merge", { run_id: run.run_id });
  const gate = await call("open_wave_gate", { run_id: run.run_id });
  assert.equal(gate.cycle, 1);
  assert.deepEqual(gate.gate_lanes.map((l) => l.lane), ["codex", "claude-blind"]);
  for (const { lane } of gate.gate_lanes) {
    const filled = path.join(run.output_dir, `gate-${lane}.prompt.md`);
    write(filled, gate.gate_lanes.find((l) => l.lane === lane).prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "filled"));
    const canned = path.join(run.output_dir, `gate-${lane}.out.md`);
    write(canned, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\nVERDICT: SHIP\n`);
    const a = call("assign_task", { run_id: gate.gate_run_id, lane, prompt_file: filled, command: `cat ${JSON.stringify(canned)} > ${JSON.stringify(canned)}.ran`, output_file: `${canned}.ran` });
    runCmd(a.command);
    call("record_result", { run_id: gate.gate_run_id, lane, exit_code: 0 });
  }
  const rec = await call("record_wave_gate", { run_id: run.run_id });
  assert.equal(rec.gate, "OPEN");
  return { one, two, gate, rec };
};

const doneIds = (run) => read(run.state_file).tasks.filter((t) => t.status === "done").map((t) => t.id).sort();
const gateVerdicts = (run) => read(run.state_file).waves.map((w) => ({ cycle: w.gate?.cycle ?? null, status: w.gate?.status ?? null }));

// both builds, driven once and cached: the off build is closed and captured before the live create starts (a new run on
// the same repo archives the closed tracker and reuses the report path)
let cache = null;
let cacheErr = null;
const both = async () => {
  if (cache) return cache;
  if (cacheErr) throw cacheErr;
  try {
    await buildBoth();
  } catch (err) {
    cacheErr = err;
    throw err;
  }
  return cache;
};
const buildBoth = async () => {
  resetRouting();
  const offLog = startLog(root);
  const off = await call("create_impl_run", { plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, light_gate_max_lines: 0, routing: "off" });
  await drive(off);
  const offDone = doneIds(off);
  const offVerdicts = gateVerdicts(off);
  const offClosed = await call("close_impl_run", { run_id: off.run_id, outcome: "complete" });
  const offReport = fs.readFileSync(offClosed.report, "utf8");
  assert.equal(offLog.count(), 0, "the off build makes no routing request");
  // the closed off run leaves its own clean lane and merge worktrees behind; the second create's leftover-worktree
  // guard refuses the repo until they are gone, so the fixture removes them (nothing is in flight)
  const wtDir = path.join(repo, ".spec-ralph", "worktrees");
  if (fs.existsSync(wtDir)) {
    for (const w of fs.readdirSync(wtDir)) {
      try {
        git(repo, "worktree", "remove", "--force", path.join(wtDir, w));
      } catch {
        fs.rmSync(path.join(wtDir, w), { recursive: true, force: true });
      }
    }
    git(repo, "worktree", "prune");
  }

  resetRouting();
  const liveLog = startLog(root);
  const live = await call("create_impl_run", { plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, light_gate_max_lines: 0, routing: "live", routing_menu: MENU });
  const liveDrive = await drive(live);
  const liveDone = doneIds(live);
  const liveVerdicts = gateVerdicts(live);
  const liveClosed = await call("close_impl_run", { run_id: live.run_id, outcome: "complete" });
  const liveReport = fs.readFileSync(liveClosed.report, "utf8");
  const liveState = read(live.state_file);
  cache = { off, live, offClosed, liveClosed, offDone, liveDone, offVerdicts, liveVerdicts, offReport, liveReport, liveState, liveLog, attestCommands: [liveDrive.one.at.command, liveDrive.two.at.command] };
  return cache;
};

// ---- the pins

test("P-14.1 the off build and the live build both return outcome complete from close_impl_run", async (t) => {
  const b = await both();
  assert.equal(b.offClosed.outcome, "complete");
  assert.equal(b.liveClosed.outcome, "complete");
  pinRan(t, "P-14.1");
});

test("P-14.2 the two builds' per-wave gate verdicts are equal and their done task ids are equal", async (t) => {
  const b = await both();
  assert.deepEqual(b.offVerdicts, [{ cycle: 1, status: "OPEN" }]);
  assert.deepEqual(b.liveVerdicts, b.offVerdicts);
  assert.deepEqual(b.offDone, ["T-1", "T-2"]);
  assert.deepEqual(b.liveDone, b.offDone);
  pinRan(t, "P-14.2");
});

test("P-14.3 the live build holds one executor decision for task 1's first assignment and one for task 2's, each on the run's fixed vendor; its report has ## Routing and replay exits 0", async (t) => {
  const b = await both();
  const fixedVendor = b.liveState.executor;
  const executors = b.liveState.routing.decisions.filter((d) => d.point === "executor");
  assert.equal(executors.length, 2);
  // one decision for each task: the same task twice is not the pair the pin asks for
  assert.deepEqual(executors.map((d) => d.task_id).sort(), ["T-1", "T-2"]);
  const expected = {
    "T-1": { iteration: 1, tier: "quick", answers: [0, 0], ran: ["claude-haiku-5-5", "high"] },
    "T-2": { iteration: 1, tier: "high", answers: [4, 4], ran: ["claude-opus-5-5", "medium"] },
  };
  for (const d of executors) {
    const want = expected[d.task_id];
    assert.ok(want, `an executor decision for ${d.task_id}`);
    assert.equal(d.iteration, want.iteration, `${d.task_id}: the first assignment`);
    assert.equal(d.mode, "live");
    assert.deepEqual([d.answers.complexity.score, d.answers.capability_deserved.score], want.answers, `${d.task_id}: the fake's answer`);
    assert.equal(d.routed.tier, want.tier, `${d.task_id}: routed tier`);
    assert.equal(d.ran.vendor, fixedVendor, `${d.task_id}: ran on the run's fixed vendor`);
    assert.equal(d.ran.tier, want.tier);
    assert.deepEqual([d.ran.model, d.ran.effort], want.ran, `${d.task_id}: the menu entry of that tier`);
    assert.equal(d.trace.vendor, fixedVendor);
    assert.equal(d.trace.vendor_reason, "the run's executor (executor_vendor says run)");
  }
  assert.equal(b.liveLog.count(), 4, "two executor and two attester requests");
  const attesters = b.liveState.routing.decisions.filter((d) => d.point === "attester");
  assert.deepEqual(attesters.map((d) => [d.task_id, d.routed.tier, d.ran.vendor]), [["T-1", "quick", "codex"], ["T-2", "high", "codex"]]);
  // the falsifying example of the plan: the routed attester vendor must have a companion path in the lane record
  for (const cmd of b.attestCommands) {
    assert.match(cmd, /codex-companion\.mjs/, "the attest command runs the codex companion (the run's attester vendor)");
    assert.match(cmd, /--model 'gpt-6\.2-sol'/, "the attest command carries the routed codex menu model");
  }
  assert.ok(b.liveReport.includes("## Routing"), "the live report has a ## Routing section");
  const replay = spawnSync(process.execPath, [path.join(RT, "bin", "routing.mjs"), "replay", b.live.state_file], { encoding: "utf8", timeout: 60000 });
  assert.equal(replay.status, 0, `replay exited ${replay.status}: ${replay.stderr}`);
  const report = JSON.parse(replay.stdout);
  assert.equal(report.differ, 0, JSON.stringify(report.differing_ids));
  assert.equal(report.agree, report.decisions);
  pinRan(t, "P-14.3");
});
