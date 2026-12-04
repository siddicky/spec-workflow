// Shared fixtures of the routing AC-10 and AC-11 pin tests (model-routing plan step 9): the test environment (its own HOME and state
// directory, the tracker imported after them), builds with the approved spec beside the plan, the gate helpers, and the scripted build
// of P-11.2 that both files read. Expected values are written out in the tests, never read from the code under test.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resetRouting, setFake } from "./routing-fixtures.mjs";
import { flow, git, makePlan, write } from "./routing-ac-flow.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BIN = path.join(HERE, "..", "bin", "routing.mjs");
export const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

const SPEC = "# spec\n\n## Stakes\n\n- Never acceptable:\n  - a verifier is never weakened\n- Routine scale: small\n";

export async function setup(prefix) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `routing-${prefix}-`)));
  process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "home"));
  process.env.HOME = path.join(root, "home");
  resetRouting();
  delete process.env.SPEC_RALPH_EXECUTOR_CMD;
  delete process.env.REX_SESSION;
  process.env.REVIEW_TRACKER_REX = "0";
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
  process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(HERE, "..", "companions");
  const { tools, setLegacyRules, TRACKER_FORMAT } = await import(path.join(HERE, "..", "server", "review-tracker.mjs"));
  setLegacyRules(true);
  const F = flow({ tools, root });
  const call = (name, args) => tools[name].run(args);
  let seq = 0;
  // a build of the plan text with the approved spec beside it, the light gate off (every gate is a full gate)
  const build = async (label, planText, extra = {}) => {
    const name = `${label}-${seq++}`;
    const repo = path.join(root, name, "repo");
    fs.mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "fixture@localhost");
    git(repo, "config", "user.name", "fixture");
    write(path.join(repo, "README.md"), "base");
    write(path.join(repo, "NOTES.md"), "notes");
    write(path.join(repo, ".gitignore"), ".spec-ralph/\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "base");
    const planFile = path.join(root, name, "p.plan.md");
    write(planFile, planText);
    write(path.join(root, name, "p.md"), SPEC);
    const run = await call("create_impl_run", { plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, light_gate_max_lines: 0, ...extra });
    return { name, repo, run };
  };
  const gateStateFile = (b, gate) => {
    const dir = path.join(b.repo, ".spec-ralph");
    const hit = fs.readdirSync(dir, { recursive: true }).find((f) => f.endsWith("review-run/tracker.json") && read(path.join(dir, f)).run_id === gate.gate_run_id);
    return path.join(dir, hit);
  };
  const filled = (b, gate, lane) => {
    const prompt = path.join(root, b.name, `gate${gate.cycle}-${lane}.prompt.md`);
    write(prompt, gate.gate_lanes.find((l) => l.lane === lane).prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "filled"));
    return prompt;
  };
  // the tracker-built review command of a gate lane (routed when the gate has an open task)
  const assignLane = (b, gate, lane) =>
    tools.assign_task.run({
      run_id: gate.gate_run_id,
      lane,
      prompt_file: filled(b, gate, lane),
      output_file: path.join(root, b.name, `gate${gate.cycle}-${lane}.out.md`),
      err_file: path.join(root, b.name, `gate${gate.cycle}-${lane}.err`),
    });
  // the lane returns a clean review of what assignLane assigned, then the cycle is recorded
  const finishLane = (b, gate, a, lane) => {
    write(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\nVERDICT: SHIP\n`);
    call("record_result", { run_id: gate.gate_run_id, lane, exit_code: 0 });
  };
  const landWave = async (b) => {
    const a = await call("assign_wave_merge", { run_id: b.run.run_id });
    F.runCommand(a.command, "true");
    await call("record_wave_merge", { run_id: b.run.run_id });
    return call("open_wave_gate", { run_id: b.run.run_id });
  };
  return { root, tools, TRACKER_FORMAT, F, call, build, gateStateFile, assignLane, finishLane, landWave, plan: makePlan };
}

// ---- the scripted build of P-11.2: ten decisions, the fake's latency given per request ----

const PLAN_11_2 = makePlan({
  slug: "report",
  steps: [
    { files: "src/a.mjs", check: "test -f README.md", title: "Add a" },
    { files: "tests/b.test.mjs", check: "test -f NOTES.md", title: "Add b tests" },
  ],
});
const lat = (ms, extra = {}) => setFake({ complexity: 0, capability: 0, latency_ms: ms, ...extra });

let memo = null;
export const scripted = (E) => (memo ??= runScripted(E));

async function runScripted(E) {
  const { F, call, build, tools } = E;
  resetRouting();
  lat(100);
  const b = await build("p112", PLAN_11_2, { routing: "live" });
  // wave 1: task A
  await F.route(b, ["T-1"]);
  const l1 = await F.assignIteration(b, "T-1"); // e1
  await F.finishIteration(b, l1, "mkdir -p src && seq 1 40 > src/a.mjs");
  lat(50);
  const a1 = await F.assignAttest(b, l1); // a1: the 40-line source diff
  F.recordAttest(b, l1, a1, "PARTIAL");
  lat(300);
  const l2 = await F.assignIteration(b, "T-1"); // e2: after a PARTIAL on a 40-line source diff
  await F.finishIteration(b, l2, "mkdir -p tests && printf 'a\\nb\\nc\\n' > tests/a.test.mjs");
  lat(150, { stakes: 0.4 });
  const a2 = await F.assignAttest(b, l2); // a2: a tests-only diff, the stakes answer 0.4
  F.recordAttest(b, l2, a2, "FIXED");
  const g1 = await E.landWave(b);
  const lanes = g1.gate_lanes.map((l) => l.lane);
  const finish = (gate, latencies) => {
    lanes.forEach((lane, i) => {
      lat(latencies[i]);
      E.finishLane(b, gate, E.assignLane(b, gate, lane), lane);
    });
  };
  finish(g1, [40, 60]); // g1, g2
  await call("record_wave_gate", { run_id: b.run.run_id });
  // wave 2: task B
  await F.route(b, ["T-2"]);
  setFake({ complexity: 4, capability: 4, confidence_capability: 0.2, latency_ms: 200 });
  const m1 = await F.assignIteration(b, "T-2"); // e3
  await F.finishIteration(b, m1, "mkdir -p src && seq 1 400 > src/b.mjs");
  setFake({ complexity: 0, capability: 0, delay_ms: 10000 });
  const a3 = await F.assignAttest(b, m1); // a3: a timeout
  F.recordAttest(b, m1, a3, "FIXED");
  const g2 = await E.landWave(b);
  finish(g2, [10, 10]); // g3, g4: the closing gate, no request
  await call("record_wave_gate", { run_id: b.run.run_id });
  resetRouting();
  const closed = await call("close_impl_run", { run_id: b.run.run_id, outcome: "complete" });
  return { b, g1, g2, closed, gateFile: E.gateStateFile(b, g1) };
}
