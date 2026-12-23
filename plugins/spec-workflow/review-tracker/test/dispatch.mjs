// bin/dispatch.mjs: the dispatcher of unattended spec-ralph build runs. It reads impl_status.next_actions over MCP stdio and takes only
// the mechanical ones (route_wave with candidates, assign/record a lane iteration, assign/record a lane attest, assign/record a wave
// merge), launching each returned worker command detached and recording it once it is done, and it stops at the first thing that
// needs a decision, or hands that one decision to a headless decider session (bin/decider.mjs) and goes on.
// Every scenario runs the real server (spawned by the dispatcher), the real lane-iter and wave-merge, and a fake executor
// (SPEC_RALPH_EXECUTOR_CMD) and a fake attester companion (a temp companion root holding only a fake codex companion, so no real lane
// can start whatever the environment says). The dispatcher is run as a subprocess: its exit codes, dispatch.log, dispatch-stop.json
// and lock are what is asserted. TypeSafe is unconfigured for the whole process: no model call is made.
// The decider is never a real session: the default command is `claude`, so SPEC_RALPH_DECIDER is a tripwire here, a `claude` shim leads
// PATH, and the helpers pass --no-decider unless a test asks for a decider (--decider with the fake below, a node script that calls
// tracker tools the way the model would: records a gate verdict, assigns with an operator_note, resets a lane, closes, pauses). The last
// test asserts the tripwire was never touched. `claude --help` (no session) is read once to check the default command's flags exist.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ALLOWED_TOOLS, DENIED_TOOLS, PLACEHOLDERS, buildPrompt, defaultTemplate, expandTemplate, shq } from "../bin/decider.mjs";
const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DISPATCH = path.join(rt, "bin", "dispatch.mjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-dispatch-"));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.BASH_DEFAULT_TIMEOUT_MS; // the dispatcher sets them for a decider session unless the environment already did
delete process.env.BASH_MAX_TIMEOUT_MS;
process.env.REVIEW_TRACKER_NO_STDIO = "1"; // this process imports the server for setup and checks; the dispatcher spawns its own
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");

// ---------------------------------------------------------------------------------------------------------------- no real session

const TRIPWIRE = path.join(root, "tripwire.log");
const REAL_CLAUDE = spawnSync("/bin/sh", ["-c", "command -v claude"], { encoding: "utf8" }).stdout.trim(); // read before the shim leads PATH
const tripwire = path.join(root, "tripwire.sh");
fs.writeFileSync(tripwire, `#!/bin/sh\necho "decider $*" >> '${TRIPWIRE}'\nexit 99\n`, { mode: 0o755 });
process.env.SPEC_RALPH_DECIDER = `${tripwire} {run_id}`;
fs.mkdirSync(path.join(root, "shim"));
fs.writeFileSync(path.join(root, "shim", "claude"), `#!/bin/sh\necho "claude $*" >> '${TRIPWIRE}'\nexit 99\n`, { mode: 0o755 });
process.env.PATH = `${path.join(root, "shim")}${path.delimiter}${process.env.PATH}`;

// ---------------------------------------------------------------------------------------------------------------- fakes

// A companion root with a fake codex only: the default attester resolves here, a real companion cannot.
const FAKE_ROOT = path.join(root, "companions");
const FAKE_ATTESTER = `// fake codex companion: task --read-only [--effort X] <prompt>. Verdicts per task come from $FAKE_ATTEST_DIR/verdicts.json
// ({"T-1": ["PARTIAL", "FIXED"]}, the last one repeats; NONE prints no verdict), the call count from $FAKE_ATTEST_DIR/<task>.n.
// $FAKE_ATTEST_PLAN: a PLAN line printed before each verdict (a plan_adherence run).
import fs from "node:fs";
import path from "node:path";
const prompt = process.argv[process.argv.length - 1];
const task = /attestation for (T-\\d+)/.exec(prompt)?.[1] ?? "T-?";
const dir = process.env.FAKE_ATTEST_DIR;
const seq = (JSON.parse(fs.readFileSync(path.join(dir, "verdicts.json"), "utf8"))[task]) ?? ["FIXED"];
const counter = path.join(dir, task + ".n");
const n = fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0;
fs.writeFileSync(counter, String(n + 1));
fs.appendFileSync(path.join(dir, "attest.log"), task + " start " + Date.now() + "\\n");
await new Promise((r) => setTimeout(r, Number(process.env.FAKE_ATTEST_SLEEP_MS ?? 0)));
// $FAKE_HOLD_ATTEST: wait (at most two minutes) until the test creates this file, so "still running" is not a matter of timing
for (let i = 0; process.env.FAKE_HOLD_ATTEST && i < 1200 && !fs.existsSync(process.env.FAKE_HOLD_ATTEST); i++) await new Promise((r) => setTimeout(r, 100));
const verdict = seq[Math.min(n, seq.length - 1)];
if (verdict !== "NONE" && process.env.FAKE_ATTEST_PLAN) console.log(process.env.FAKE_ATTEST_PLAN);
if (verdict !== "NONE") console.log("ATTEST " + task + ": " + verdict + " — fake attester, call " + (n + 1));
fs.appendFileSync(path.join(dir, "attest.log"), task + " end " + Date.now() + "\\n");
`;
fs.mkdirSync(path.join(FAKE_ROOT, "codex", "9.9.9", "scripts"), { recursive: true });
fs.writeFileSync(path.join(FAKE_ROOT, "codex", "9.9.9", "scripts", "codex-companion.mjs"), FAKE_ATTESTER);
process.env.REVIEW_TRACKER_COMPANION_ROOT = FAKE_ROOT;
// the executor: records when it starts and ends (per lane directory) and changes a file in between; with $FAKE_HOLD_EXEC it waits (at
// most two minutes) until the test creates that file
process.env.SPEC_RALPH_EXECUTOR_CMD = `d=$(basename "$PWD"); echo "$d start $(node -e 'console.log(Date.now())')" >> "$FAKE_LOG"; n=0; while [ -n "$FAKE_HOLD_EXEC" ] && [ ! -e "$FAKE_HOLD_EXEC" ] && [ $n -lt 1200 ]; do sleep 0.1; n=$((n+1)); done; echo "iter $SPEC_RALPH_ITER" >> "work-$d.txt"; echo "$d end $(node -e 'console.log(Date.now())')" >> "$FAKE_LOG"`;

const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true); // these builds have no runtime and no recipe: old rules (PD-1)
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const readIf = (p) => { try { return read(p); } catch { return null; } };
const exists = (p) => fs.existsSync(p);
const only = process.argv[2] ? new RegExp(process.argv[2]) : null;
let passed = 0, failed = 0;
const test = async (name, fn) => {
  if (only && !only.test(name)) return;
  try { await fn(); passed++; console.log(`PASS: ${name}`); } catch (e) { failed++; console.log(`FAIL: ${name}\n  ${String(e.stack ?? e).split("\n").slice(0, 8).join("\n  ")}`); }
};
const call = async (name, args) => tools[name].run(args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond, what, ms = 40000) => { const t0 = Date.now(); while (!(await cond())) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`); await sleep(100); } };
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const makeRepo = (name) => {
  const repo = path.join(root, name); fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "fixture@localhost"); git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  git(repo, "add", "."); git(repo, "commit", "-qm", "base");
  return repo;
};
const planText = (n) => `# dispatch fixture
> Status: APPROVED by user on 2026-11-21

## Steps

${Array.from({ length: n }, (_, i) => `${i + 1}. **Write ${i + 1}.** Create \`src/f${i + 1}.txt\`.\n   Files: \`src/f${i + 1}.txt\`\n   Depends on: none`).join("\n")}

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
${["f", "s", "r"].slice(0, n).map((flag, i) => `| AC-${i + 1} | ${i + 1} | [static_assertion] [existing] \`test -${flag} README.md\` |`).join("\n")}

## Verification

- \`test -f README.md\`
`;

// ---------------------------------------------------------------------------------------------------------------- scenarios

const scenarios = [];
const launched = []; // process groups started by the test itself (not by the dispatcher)
// A run on its own repo with its own fake-companion directory; env is what the dispatcher (and so every worker) inherits.
const scenario = async (name, { steps = 1, verdicts = {}, unattended = true, maxLanes, holdExec = false, holdAttest = false, attestSleepMs = 0, planLine = null, create = {} } = {}) => {
  const repo = makeRepo(name);
  const plan = path.join(root, `${name}.plan.md`); write(plan, planText(steps));
  const run = await call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, unattended, ...(maxLanes ? { max_lanes: maxLanes } : {}), ...create });
  const dir = path.join(root, `${name}-fake`); write(path.join(dir, "verdicts.json"), verdicts);
  const env = { ...process.env, FAKE_LOG: path.join(dir, "exec.log"), FAKE_ATTEST_DIR: dir, FAKE_ATTEST_SLEEP_MS: String(attestSleepMs), FAKE_DECIDER_DIR: dir };
  delete env.REVIEW_TRACKER_NO_STDIO;
  if (holdExec) env.FAKE_HOLD_EXEC = path.join(dir, "release-exec");
  if (holdAttest) env.FAKE_HOLD_ATTEST = path.join(dir, "release-attest");
  if (planLine) env.FAKE_ATTEST_PLAN = planLine;
  const fx = {
    name, repo, run, id: run.run_id, dir, env, runDir: run.output_dir,
    state: () => read(run.state_file),
    status: () => call("impl_status", { run_id: run.run_id }),
    route: (ids) => call("route_wave", { run_id: run.run_id, candidates: ids.map((task_id) => ({ task_id })) }),
    attestCount: (task = "T-1") => Number(readIf(path.join(dir, `${task}.n`)) ?? 0),
    release: (what) => write(env[`FAKE_HOLD_${what.toUpperCase()}`], "go"), // let the held executors ("exec") or attesters ("attest") finish
  };
  scenarios.push(fx);
  return fx;
};
const readLog = (fx) => { try { return fs.readFileSync(path.join(fx.runDir, "dispatch.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const actionsOf = (log) => log.filter((e) => e.tool !== "dispatch" && e.tool !== "worker" && e.tool !== "decider");
const toolsOf = (log) => actionsOf(log).map((e) => e.tool);
const stopOf = (fx) => readIf(path.join(fx.runDir, "dispatch-stop.json"));
const result = (r, fx) => ({ code: r.status, out: r.stdout, err: r.stderr, log: readLog(fx), stop: stopOf(fx) });
// run the dispatcher to its stop; without { decider: true } it is told --no-decider (the 17 scenarios that stop at a decision)
const dispatch = (fx, args = [], { env = {}, run = fx.id, timeout = 300000, decider = false } = {}) =>
  result(spawnSync(process.execPath, [DISPATCH, "--run", run, "--poll-sec", "0.2", ...(decider ? [] : ["--no-decider"]), ...args], { env: { ...fx.env, ...env }, encoding: "utf8", timeout }), fx);
// start it and keep going: resolves with the result when it exits
const dispatchAsync = (fx, args = [], { decider = false } = {}) => {
  const child = spawn(process.execPath, [DISPATCH, "--run", fx.id, "--poll-sec", "0.2", ...(decider ? [] : ["--no-decider"]), ...args], { env: fx.env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (err += d));
  const done = new Promise((res) => child.on("exit", (code) => res({ code, out, err, log: readLog(fx), stop: stopOf(fx) })));
  return { child, done };
};
// a worker command launched by hand, detached like the dispatcher launches it (the way a chat session's background task would)
const launchByHand = (command, env) => {
  const child = spawn("/bin/sh", ["-c", command], { detached: true, stdio: "ignore", env });
  child.unref(); launched.push(child.pid);
  return child.pid;
};
// the exec log: [{lane, start, end}] per iteration, in order
const execLines = (fx) => (fs.existsSync(fx.env.FAKE_LOG) ? fs.readFileSync(fx.env.FAKE_LOG, "utf8") : "").trim().split("\n").filter(Boolean);
const intervals = (fx) => {
  const rows = [], open = new Map();
  for (const line of execLines(fx)) {
    const [lane, kind, ms] = line.split(" ");
    if (kind === "start") open.set(lane, Number(ms)); else rows.push({ lane, start: open.get(lane), end: Number(ms) });
  }
  return rows;
};
const stopWorkers = async (fx) => {
  for (const f of fs.existsSync(fx.run.state_file) ? read(fx.run.state_file).lanes : []) {
    for (const file of [f.pid_file, f.child_pid_file].filter(Boolean)) killRecord(file);
  }
  const lanesDir = path.join(fx.runDir, "lanes");
  if (exists(lanesDir)) for (const l of fs.readdirSync(lanesDir)) for (const f of fs.readdirSync(path.join(lanesDir, l))) if (f.endsWith(".pid")) killRecord(path.join(lanesDir, l, f));
};
const killRecord = (file) => {
  try {
    const m = /^(\d+)\s+(\d+)/.exec(fs.readFileSync(file, "utf8"));
    if (!m) return;
    for (const target of [-Number(m[2]), Number(m[1])]) try { process.kill(target, "SIGKILL"); } catch {}
  } catch {}
};
const FORBIDDEN = ["close_impl_run", "open_wave_gate", "record_wave_gate", "resolve_task", "resolve_remote_hold", "reset_lane", "set_unattended", "set_run_executor", "unpause_impl_run", "pause_impl_run", "retry_wave_verification", "adjudicate", "attest", "set_wave_cap", "rerun_lane_checks"];
const ALLOWED = new Set(["route_wave", "assign_lane_iteration", "record_lane_iteration", "assign_lane_attest", "record_lane_attest", "assign_wave_merge", "record_wave_merge"]);

// The fake decider: what the headless session does, as a node script that calls the tracker tools the way the model would (the server
// module in this process's own way: tools[name].run). Mode per session from $FAKE_DECIDER_MODES (a JSON list indexed by the session
// number, the last one repeats): auto (takes the pending decision as the skill's "Unattended runs" says: a gate to its recorded verdict
// with the gate lane's hand-written review, a replan by assign_lane_iteration with an operator_note, a lane by reset_lane, a failed merge
// by assign_wave_merge, the close as complete; it never launches what an assign call returns), noop (exits 0 and does nothing), fail
// (exits 3), pause (pause_impl_run), hang (a child that sleeps and never returns). Every session is logged to $FAKE_DECIDER_DIR/decider.log.
const FAKE_DECIDER = `import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
process.env.REVIEW_TRACKER_NO_STDIO = "1";
const run = process.env.SPEC_RALPH_RUN_ID;
const dir = process.env.FAKE_DECIDER_DIR;
const n = Number(process.env.SPEC_RALPH_DECISION);
const modes = JSON.parse(process.env.FAKE_DECIDER_MODES ?? '["auto"]');
const mode = modes[Math.min(n - 1, modes.length - 1)];
const log = (decision) => {
  fs.appendFileSync(path.join(dir, "decider.log"), JSON.stringify({ n, mode, kind: process.env.SPEC_RALPH_STOP_KIND, cwd: fs.realpathSync(process.cwd()), state_dir: process.env.REVIEW_TRACKER_STATE_DIR, run, prompt_file: process.env.SPEC_RALPH_PROMPT_FILE, bash_max: process.env.BASH_MAX_TIMEOUT_MS, tool: decision?.tool ?? null, argv: process.argv.slice(2) }) + "\\n");
  console.log("fake decider session " + n + " (" + mode + ") on " + (decision?.tool ?? "nothing"));
};
// the modes that never touch the tracker act before the server module loads (a loaded machine takes seconds to load it)
if (mode === "noop") { log(null); process.exit(0); }
if (mode === "fail") { log(null); process.exit(3); }
if (mode === "hang") {
  log(null);
  const child = spawn("sleep", ["300"], { stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "hang.pids"), process.pid + " " + child.pid + "\\n");
  await new Promise(() => {});
}
const { tools } = await import("__SERVER_URL__");
const call = (name, args = {}) => tools[name].run({ run_id: run, ...args });
const st = await call("impl_status");
const decision = st.next_actions.find((a) => !a.mechanical) ?? null;
log(decision);
if (mode === "pause") { await call("pause_impl_run", { reason: "fake decider cannot go on" }); process.exit(0); }
const tool = decision?.tool;
if (/^replan:/.test(decision?.why ?? "")) {
  const found = st.replan[0].findings;
  const rule = "RULE (fake decider): " + found.length + " findings, outputs " + found.map((f) => f.output_file).join(",");
  // a task that came back as returned is pending at route_wave: route it, then assign it with the rule
  if (tool === "route_wave") await call("route_wave", { candidates: decision.args.candidates });
  await call("assign_lane_iteration", { task_id: st.replan[0].task, operator_note: rule });
} else if (tool === "open_wave_gate" || tool === "record_wave_gate") {
  const gate = await call("open_wave_gate");
  for (const lane of gate.gate_lanes ?? []) {
    const prompt = path.join(dir, "gate-" + gate.cycle + "-" + lane.lane + ".md");
    fs.writeFileSync(prompt, lane.prompt_skeleton.replace(/\\{\\{[A-Z_]+\\}\\}/g, "fixture"));
    const a = await call("assign_task", { run_id: gate.gate_run_id, lane: lane.lane, prompt_file: prompt });
    fs.writeFileSync(a.output_file, "SPEC_FLOW_REVIEW " + JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] }) + "\\n" + (lane.role === "attack" ? "" : "VERDICT: SHIP\\n"));
    await call("record_result", { run_id: gate.gate_run_id, lane: lane.lane });
  }
  await call("record_wave_gate");
} else if (tool === "close_impl_run") await call("close_impl_run", { outcome: "complete", reason: "fake decider: QA pass not run (unattended)" });
else if (tool === "reset_lane") {
  await call("reset_lane", { lane_id: decision.args.lane_id });
  await call("assign_lane_iteration", { task_id: st.lanes.find((l) => l.id === decision.args.lane_id).task_id });
} else if (tool === "assign_wave_merge") await call("assign_wave_merge");
else await call("pause_impl_run", { reason: "fake decider has no rule for " + tool });
// auto-pause: decide as auto, then the operator pauses before the session returns
if (mode === "auto-pause") await call("pause_impl_run", { reason: "operator paused while the session ran" });
`;
const FAKE_PATH = path.join(root, "fake-decider.mjs");
fs.writeFileSync(FAKE_PATH, FAKE_DECIDER.replace("__SERVER_URL__", pathToFileURL(path.join(rt, "server", "review-tracker.mjs")).href));
const FAKE_TEMPLATE = `node ${shq(FAKE_PATH)} {prompt_file}`;
const deciderLog = (fx) => { try { return fs.readFileSync(path.join(fx.dir, "decider.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const deciderRows = (log, event) => log.filter((e) => e.tool === "decider" && (!event || e.args.event === event));
const withDecider = (fx, modes, args = []) => { fx.env.FAKE_DECIDER_MODES = JSON.stringify(modes); return dispatch(fx, ["--decider", FAKE_TEMPLATE, ...args], { decider: true }); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

try {
  await test("a routed wave runs unattended: iteration, PARTIAL, iteration, FIXED, the wave merge, then it stops at the gate", async () => {
    const fx = await scenario("flow", { verdicts: { "T-1": ["PARTIAL", "FIXED"] }, attestSleepMs: 600 });
    await fx.route(["T-1"]);
    const r = dispatch(fx);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.deepEqual(toolsOf(r.log), [
      "assign_lane_iteration", "record_lane_iteration", "assign_lane_attest", "record_lane_attest",
      "assign_lane_iteration", "record_lane_iteration", "assign_lane_attest", "record_lane_attest",
      "assign_wave_merge", "record_wave_merge",
    ], `stopped: ${r.stop?.reason} | ${r.out}${r.err}`);
    assert.ok(toolsOf(r.log).every((t) => ALLOWED.has(t) && !FORBIDDEN.includes(t)));
    const st = await fx.status();
    assert.equal(st.tasks[0].status, "done");
    assert.equal(st.lanes[0].iterations, 2);
    assert.equal(fx.attestCount(), 2, "one attester call per attempt, never a second one for the same step");
    assert.equal(st.waves[0].merge.merged.length, 1);
    assert.equal(st.waves[0].gate, null, "the gate is not opened");
    assert.deepEqual(st.next_actions.map((a) => [a.tool, a.mechanical]), [["open_wave_gate", false]]);
    // the stop file
    assert.deepEqual(Object.keys(r.stop).sort(), ["at", "last_action", "next_actions", "reason"]);
    assert.match(r.stop.reason, /^gate: open_wave_gate needs a decision/);
    assert.deepEqual(r.stop.next_actions.map((a) => a.tool), ["open_wave_gate"]);
    assert.equal(r.stop.last_action.tool, "record_wave_merge");
    assert.match(r.stop.last_action.outcome, /^ok: wave 1 merge recorded/);
    // the log
    for (const e of actionsOf(r.log)) {
      assert.deepEqual(Object.keys(e).sort(), ["args", "duration_ms", "outcome", "tool", "ts"]);
      assert.match(e.outcome, /^ok/);
      assert.equal(e.args.run_id, undefined);
    }
    assert.match(actionsOf(r.log)[0].outcome, /launched, pid \d+$/);
    assert.deepEqual(r.log.filter((e) => e.tool === "dispatch").map((e) => e.args.event), ["start", "stop"]);
    assert.ok(!exists(path.join(fx.runDir, "dispatch.lock")), "the lock is released");
    assert.equal(r.out.trim().split("\n").length, 1, "one line is printed");
    assert.match(r.out, /stopped, gate: open_wave_gate needs a decision.*\| next: open_wave_gate \| 10 action\(s\) taken/);
    // nothing of the log carries a prompt
    assert.ok(!fs.readFileSync(path.join(fx.runDir, "dispatch.log"), "utf8").includes("spec-ralph attestation"));
  });

  await test("it starts from a fresh run: route_wave is taken like any mechanical action (--max-actions 1 stops right after it)", async () => {
    const fx = await scenario("fresh", { steps: 2 });
    const r = dispatch(fx, ["--max-actions", "1"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.deepEqual(toolsOf(r.log), ["route_wave"]);
    assert.deepEqual(actionsOf(r.log)[0].args, { candidates: ["T-1", "T-2"] });
    assert.match(actionsOf(r.log)[0].outcome, /^ok: wave 1 picked T-1, T-2/);
    assert.match(r.stop.reason, /^max_actions: 1 action\(s\) taken/);
    const st = await fx.status();
    assert.equal(st.wave, 1);
    assert.equal(st.lanes.length, 0, "no lane was assigned past the budget");
  });

  await test("a run that is not unattended is refused with exit 3 and nothing is taken (--dry-run says the same)", async () => {
    const fx = await scenario("not-authorized", { unattended: false });
    await fx.route(["T-1"]);
    const r = dispatch(fx);
    assert.equal(r.code, 3, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^not_authorized: the run is not unattended/);
    assert.deepEqual(toolsOf(r.log), []);
    assert.equal((await fx.status()).lanes.length, 0);
    assert.ok(!exists(path.join(fx.runDir, "dispatch.lock")));
    const dry = dispatch(fx, ["--dry-run"]);
    assert.equal(dry.code, 3);
    assert.match(dry.out, /would stop: not_authorized/);
  });

  await test("it stops at a pause (exit 0, nothing taken) and goes on when the run is unpaused", async () => {
    const fx = await scenario("paused");
    await fx.route(["T-1"]);
    await call("pause_impl_run", { run_id: fx.id, reason: "operator break" });
    const r = dispatch(fx);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^paused: operator break/);
    assert.deepEqual(toolsOf(r.log), []);
    assert.equal(r.stop.next_actions[0].tool, "unpause_impl_run");
    assert.equal((await fx.status()).lanes.length, 0);
    await call("unpause_impl_run", { run_id: fx.id });
    const again = dispatch(fx, ["--once"]);
    assert.deepEqual(toolsOf(again.log), ["assign_lane_iteration"]);
    await stopWorkers(fx);
  });

  await test("a closed run stops with exit 0 and an unknown run or bad arguments with exit 2", async () => {
    const fx = await scenario("closed");
    await call("close_impl_run", { run_id: fx.id, outcome: "aborted", reason: "test" });
    const r = dispatch(fx);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^closed: the run is closed \(aborted\)/);
    const unknown = dispatch(fx, [], { run: "no-such-run" });
    assert.equal(unknown.code, 2);
    assert.match(unknown.err, /unknown run_id/);
    const usage = spawnSync(process.execPath, [DISPATCH, "--poll-sec", "0"], { encoding: "utf8" });
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /usage: node bin\/dispatch\.mjs/);
  });

  await test("replan: two reviews in a row that found defects stop it before the next iteration is assigned", async () => {
    const fx = await scenario("replan", { verdicts: { "T-1": ["PARTIAL", "PARTIAL", "FIXED"] } });
    await fx.route(["T-1"]);
    const r = dispatch(fx);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^replan: assign_lane_iteration needs a decision \(replan: T-1/);
    assert.deepEqual(toolsOf(r.log), [
      "assign_lane_iteration", "record_lane_iteration", "assign_lane_attest", "record_lane_attest",
      "assign_lane_iteration", "record_lane_iteration", "assign_lane_attest", "record_lane_attest",
    ]);
    const st = await fx.status();
    assert.equal(st.replan[0].task, "T-1");
    assert.equal(st.lanes[0].iterations, 2, "the third iteration was not assigned");
    assert.equal(st.lanes[0].status, "checking");
    assert.equal(fx.attestCount(), 2);
    assert.deepEqual(r.stop.next_actions.map((a) => [a.tool, a.mechanical]), [["assign_lane_iteration", false]]);
    assert.equal(r.stop.last_action.tool, "record_lane_attest");
  });

  await test("a finished iteration nobody recorded is recorded, not assigned again", async () => {
    const fx = await scenario("finished-unrecorded");
    await fx.route(["T-1"]);
    const a = await call("assign_lane_iteration", { run_id: fx.id, task_id: "T-1" });
    const ran = spawnSync("/bin/sh", ["-c", a.command], { env: fx.env, encoding: "utf8", timeout: 120000 });
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal((await fx.status()).lanes[0].reported_status, "finished_unrecorded");
    const r = dispatch(fx, ["--once"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.deepEqual(toolsOf(r.log), ["record_lane_iteration"]);
    const st = fx.state();
    assert.equal(st.lanes[0].attempts.length, 1, "one attempt: it was never assigned twice");
    assert.equal(st.lanes[0].status, "attesting");
    assert.match(r.stop.reason, /^once: nothing more to take/);
  });

  await test("the tracker keeps a worker's arguments, not its command: path_env is not stored per assignment, impl_status rebuilds the same command", async () => {
    const fx = await scenario("launch-spec");
    await fx.route(["T-1"]);
    const a = await call("assign_lane_iteration", { run_id: fx.id, task_id: "T-1" });
    const lane = fx.state().lanes[0];
    assert.equal(lane.launch_command, undefined);
    assert.equal(lane.launch_spec.bin, "lane-iter.mjs");
    assert.ok(!lane.launch_spec.args.includes("--path-env"), "path_env is the run's, not stored with the lane");
    assert.ok(!JSON.stringify(lane.launch_spec).includes(process.env.PATH));
    assert.equal((await fx.status()).lanes[0].launch.command, a.command);
    // a tracker from before keeps its stored command string, and impl_status returns it as is
    const st = fx.state();
    delete st.lanes[0].launch_spec;
    st.lanes[0].launch_command = "legacy lane command";
    write(fx.run.state_file, st);
    assert.equal((await fx.status()).lanes[0].launch.command, "legacy lane command");
  });

  await test("an iteration still running is waited for, then recorded (never a second launch)", async () => {
    const fx = await scenario("running", { holdExec: true });
    await fx.route(["T-1"]);
    const a = await call("assign_lane_iteration", { run_id: fx.id, task_id: "T-1" });
    launchByHand(a.command, fx.env);
    await waitFor(() => exists(path.join(a.out_dir, "lane.pid")), "lane.pid");
    const once = dispatch(fx, ["--once"]);
    assert.equal(once.code, 0, `${once.out}${once.err}`);
    assert.deepEqual(toolsOf(once.log), []);
    assert.match(once.stop.reason, /^once: nothing more to take \(workers are still running\)/);
    assert.equal(fx.state().lanes[0].attempts.length, 1);
    // a dispatcher that waits: it records the iteration when the worker is done, then the budget is spent
    const loop = dispatchAsync(fx, ["--max-actions", "1"]);
    await waitFor(() => readLog(fx).some((e) => e.tool === "dispatch" && e.args.event === "start"), "the dispatcher to start"); // it has read the board by then; one poll with a running worker taking nothing is the --once check above
    assert.deepEqual(toolsOf(readLog(fx)), [], "still running: it only waits");
    fx.release("exec");
    const done = await loop.done;
    assert.equal(done.code, 0, `${done.out}${done.err}`);
    assert.deepEqual(toolsOf(done.log), ["record_lane_iteration"]);
    assert.match(done.stop.reason, /^max_actions: 1/);
    const st = fx.state();
    assert.equal(st.lanes[0].attempts.length, 1);
    assert.equal(st.lanes[0].iterations, 1);
    assert.equal(intervals(fx).length, 1, "the executor ran once");
  });

  await test("an attester launched elsewhere is waited for while it runs and recorded when it has answered, never assigned twice", async () => {
    const fx = await scenario("attest-foreign", { holdAttest: true });
    await fx.route(["T-1"]);
    const a = await call("assign_lane_iteration", { run_id: fx.id, task_id: "T-1" });
    assert.equal(spawnSync("/bin/sh", ["-c", a.command], { env: fx.env, encoding: "utf8", timeout: 120000 }).status, 0);
    await call("record_lane_iteration", { run_id: fx.id, lane_id: a.lane_id });
    const at = await call("assign_lane_attest", { run_id: fx.id, lane_id: a.lane_id });
    launchByHand(at.command, fx.env); // no process record of the dispatcher's own: only the output file can say it is done
    await waitFor(() => fx.attestCount() === 1, "the fake attester to start");
    const waiting = dispatch(fx, ["--once"]);
    assert.equal(waiting.code, 0, `${waiting.out}${waiting.err}`);
    assert.deepEqual(toolsOf(waiting.log), []);
    assert.match(waiting.stop.reason, /^once: nothing more to take \(workers are still running\)/);
    fx.release("attest");
    await waitFor(() => /ATTEST T-1/.test(fs.readFileSync(at.output_file, "utf8")), "the attester's answer");
    const done = dispatch(fx, ["--once"]);
    assert.deepEqual(toolsOf(done.log), ["record_lane_attest"]);
    const st = fx.state();
    assert.equal(st.lanes[0].attest_count, 1);
    assert.equal(st.lanes[0].status, "done");
    assert.equal(fx.attestCount(), 1);
  });

  await test("a second dispatcher on the run is refused (exit 2); the first stops on SIGTERM and frees the lock", async () => {
    const fx = await scenario("lock", { holdExec: true });
    await fx.route(["T-1"]);
    const first = dispatchAsync(fx);
    await waitFor(() => toolsOf(readLog(fx)).includes("assign_lane_iteration"), "the first dispatcher to launch the lane");
    const lock = read(path.join(fx.runDir, "dispatch.lock"));
    assert.deepEqual(Object.keys(lock).sort(), ["host", "lstart", "pid", "run_id", "started_at"]);
    assert.equal(lock.pid, first.child.pid);
    assert.equal(lock.host, os.hostname());
    const second = dispatch(fx);
    assert.equal(second.code, 2, `${second.out}${second.err}`);
    assert.match(second.err, /another dispatcher is running this run: pid \d+/);
    assert.equal(second.stop, null, "the refused one writes no stop file");
    assert.equal(toolsOf(second.log).length, 1, "and takes no action");
    first.child.kill("SIGTERM");
    const r = await first.done;
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.equal(r.stop.reason, "signal: SIGTERM");
    assert.ok(!exists(path.join(fx.runDir, "dispatch.lock")));
    await stopWorkers(fx);
  });

  await test("a stale lock (its dispatcher is dead) is taken over; a lock of another host refuses", async () => {
    const fx = await scenario("stale-lock");
    await fx.route(["T-1"]);
    await call("pause_impl_run", { run_id: fx.id, reason: "keep it idle" });
    const lockFile = path.join(fx.runDir, "dispatch.lock");
    write(lockFile, { pid: 99999999, host: os.hostname(), lstart: "Mon Jan  1 00:00:00 2001", started_at: "2001-01-01T00:00:00.000Z", run_id: fx.id });
    const taken = dispatch(fx);
    assert.equal(taken.code, 0, `${taken.out}${taken.err}`);
    assert.match(taken.stop.reason, /^paused/);
    assert.ok(!exists(lockFile), "taken over, then released");
    // a live pid with another start time is a reused pid: stale too
    write(lockFile, { pid: process.pid, host: os.hostname(), lstart: "Mon Jan  1 00:00:00 2001", started_at: "2001-01-01T00:00:00.000Z", run_id: fx.id });
    assert.equal(dispatch(fx).code, 0);
    // another host: liveness cannot be told, so it refuses and leaves the file alone
    write(lockFile, { pid: 4242, host: "elsewhere.example", lstart: "x", started_at: "2001-01-01T00:00:00.000Z", run_id: fx.id });
    const other = dispatch(fx);
    assert.equal(other.code, 2);
    assert.match(other.err, /held by pid 4242 on host elsewhere\.example/);
    assert.ok(exists(lockFile));
  });

  await test("--dry-run prints what it would do and launches, assigns and writes nothing", async () => {
    const fx = await scenario("dry-run", { steps: 2 });
    await fx.route(["T-1", "T-2"]);
    const r = dispatch(fx, ["--dry-run"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.match(r.out, /would assign_lane_iteration \{"task_id":"T-1"\} and launch the command it returns/);
    assert.match(r.out, /would assign_lane_iteration \{"task_id":"T-2"\}/);
    assert.equal((await fx.status()).lanes.length, 0);
    for (const f of ["dispatch.log", "dispatch-stop.json", "dispatch.lock"]) assert.ok(!exists(path.join(fx.runDir, f)), `${f} was written`);
    assert.ok(!exists(fx.env.FAKE_LOG), "no executor ran");
  });

  await test("--once takes one action per lane and leaves; two lanes of a wave run at the same time within max_lanes", async () => {
    const fx = await scenario("concurrent", { steps: 3, maxLanes: 2, holdExec: true });
    const routed = await fx.route(["T-1", "T-2", "T-3"]);
    assert.deepEqual(routed.picked, ["T-1", "T-2"], "max_lanes 2 picks two of three");
    const once = dispatch(fx, ["--once"]);
    assert.equal(once.code, 0, `${once.out}${once.err}`);
    assert.deepEqual(toolsOf(once.log), ["assign_lane_iteration", "assign_lane_iteration"]);
    assert.deepEqual(actionsOf(once.log).map((e) => e.args.task_id), ["T-1", "T-2"]);
    assert.match(once.stop.reason, /^once: nothing more to take \(workers are still running\)/);
    // both executors are inside their iteration at once: each has started and neither has ended, until the test lets them go
    await waitFor(() => execLines(fx).filter((l) => / start /.test(l)).length === 2, "both executors to start");
    assert.equal(execLines(fx).filter((l) => / end /.test(l)).length, 0);
    const st = await fx.status();
    assert.equal(fx.state().max_lanes, 2);
    assert.deepEqual(st.lanes.map((l) => [l.status, l.reported_status]), [["running", "running"], ["running", "running"]], "both workers outlive the dispatcher");
    fx.release("exec");
    const r = dispatch(fx);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^gate: open_wave_gate/);
    const rows = intervals(fx);
    assert.equal(rows.length, 2);
    assert.ok(rows[0].start < rows[1].end && rows[1].start < rows[0].end, `the two executors overlapped: ${JSON.stringify(rows)}`);
    const peak = Math.max(...rows.flatMap((x) => [x.start]).map((t) => rows.filter((y) => y.start <= t && t < y.end).length));
    assert.ok(peak <= 2, `at most max_lanes executors at once (saw ${peak})`);
    const final = await fx.status();
    assert.deepEqual(final.tasks.map((t) => t.status), ["done", "done", "pending"]);
    assert.equal(final.waves[0].merge.merged.length, 2);
  });

  await test("--max-actions N stops after N actions", async () => {
    const fx = await scenario("max-actions");
    await fx.route(["T-1"]);
    const r = dispatch(fx, ["--max-actions", "3"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.deepEqual(toolsOf(r.log), ["assign_lane_iteration", "record_lane_iteration", "assign_lane_attest"]);
    assert.match(r.stop.reason, /^max_actions: 3 action\(s\) taken/);
    assert.equal(r.stop.last_action.tool, "assign_lane_attest");
    await stopWorkers(fx);
  });

  await test("a tool error stops with exit 2 and names the tool; a record the tracker refuses is the same", async () => {
    const fx = await scenario("tool-error");
    await fx.route(["T-1"]);
    const r = dispatch(fx, [], { env: { SPEC_RALPH_EXECUTOR_CMD: "" } }); // no executor command and no real companion in the fake root: assign refuses
    assert.equal(r.code, 2, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^error: assign_lane_iteration failed: no claude companion found/);
    assert.match(r.stop.last_action.outcome, /^error: no claude companion found/);
    assert.equal(r.stop.last_action.tool, "assign_lane_iteration");
    assert.match(r.err, /stopped, error: assign_lane_iteration failed/);
    assert.equal((await fx.status()).lanes.length, 0, "the refused assignment changed nothing");
    assert.ok(!exists(path.join(fx.runDir, "dispatch.lock")));
    // an attester that answers without a verdict: record_lane_attest refuses, the dispatcher does not guess
    const fy = await scenario("record-refused", { verdicts: { "T-1": ["NONE"] } });
    await fy.route(["T-1"]);
    const s = dispatch(fy);
    assert.equal(s.code, 2, `${s.out}${s.err}`);
    assert.match(s.stop.reason, /^error: record_lane_attest failed: no `ATTEST T-1/);
    assert.deepEqual(toolsOf(s.log), ["assign_lane_iteration", "record_lane_iteration", "assign_lane_attest", "record_lane_attest"]);
    assert.match(actionsOf(s.log).at(-2).outcome, /^ok/);
    assert.match(actionsOf(s.log).at(-1).outcome, /^error: no `ATTEST/);
  });

  await test("what only the operator can settle stops it: a lane to reset, a merge nobody runs, a failed merge, an attester that vanished", async () => {
    const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
    const patch = (fx, fn) => { const st = fx.state(); fn(st); write(fx.run.state_file, st); };
    // a lane assigned ten minutes ago whose worker never started: impl_status says reset_lane, which is never the dispatcher's call
    const lane = await scenario("lane-failed");
    await lane.route(["T-1"]);
    await call("assign_lane_iteration", { run_id: lane.id, task_id: "T-1" });
    patch(lane, (st) => { st.lanes[0].assigned_at = ago(10); });
    const a = dispatch(lane, ["--once"]);
    assert.equal(a.code, 0, `${a.out}${a.err}`);
    assert.match(a.stop.reason, /^lane_failed: reset_lane needs a decision/);
    assert.deepEqual(toolsOf(a.log), []);
    assert.equal(lane.state().lanes[0].status, "running");
    // the merge: assigned, nobody launched it, no result after the wait; then a result that says it failed
    const m = await scenario("merge-states");
    await m.route(["T-1"]);
    const four = dispatch(m, ["--max-actions", "4"]);
    assert.equal(four.code, 0, `${four.out}${four.err}`);
    assert.equal(m.state().lanes[0].status, "done");
    const merge = await call("assign_wave_merge", { run_id: m.id });
    patch(m, (st) => { st.waves[0].merge_assigned.assigned_at = ago(10); });
    const gone = dispatch(m, ["--once"]);
    assert.equal(gone.code, 0, `${gone.out}${gone.err}`);
    assert.match(gone.stop.reason, /^worker_gone: record_wave_merge: the wave merge is not running and wrote no result\.json/);
    assert.deepEqual(toolsOf(gone.log), toolsOf(four.log), "nothing more was taken");
    write(merge.result_path, { wave: 1, error: "boom" });
    const failed = dispatch(m, ["--once"]);
    assert.match(failed.stop.reason, /^merge_failed: assign_wave_merge needs a decision/);
    assert.deepEqual(toolsOf(failed.log), toolsOf(four.log));
    // an attester nobody launched: the dispatcher does not guess that it is gone before the companion's own timeout has passed
    const at = await scenario("attest-gone");
    await at.route(["T-1"]);
    assert.equal(dispatch(at, ["--max-actions", "2"]).code, 0);
    const asg = await call("assign_lane_attest", { run_id: at.id, lane_id: "L-1" });
    write(asg.output_file, "ATTEST T-1: FIXED|PARTIAL|NOT-FIXED — <evidence>\n"); // the prompt's template echoed back is not a verdict
    const early = dispatch(at, ["--once"]);
    assert.match(early.stop.reason, /^once: nothing more to take \(workers are still running\)/);
    patch(at, (st) => { st.lanes[0].attest.assigned_at = ago(40); });
    const late = dispatch(at, ["--once"]);
    assert.equal(late.code, 0, `${late.out}${late.err}`);
    assert.match(late.stop.reason, /^worker_gone: record_lane_attest: the attester of L-1 is not running and wrote no ATTEST line/);
    assert.equal(at.attestCount(), 0, "no attester was started");
    assert.equal(toolsOf(late.log).length, 2, "and nothing was assigned again");
  });

  await test("revoking the authorization stops it at the next poll with exit 3", async () => {
    const fx = await scenario("revoked", { holdExec: true });
    await fx.route(["T-1"]);
    const d = dispatchAsync(fx);
    await waitFor(() => toolsOf(readLog(fx)).includes("assign_lane_iteration"), "the lane to be launched");
    await call("set_unattended", { run_id: fx.id, unattended: false, reason: "the operator is back" });
    const r = await d.done;
    assert.equal(r.code, 3, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^not_authorized/);
    assert.deepEqual(toolsOf(r.log), ["assign_lane_iteration"]);
    await stopWorkers(fx);
  });

  // ------------------------------------------------------------------------------------------------------------ the decider

  await test("a full unattended build ends in a complete close with no stop: lanes and merges by the dispatcher, each gate and the close by a decider session", async () => {
    const fx = await scenario("full", { steps: 2, maxLanes: 1 });
    await fx.route(["T-1", "T-2"]); // max_lanes 1: wave 1 picks T-1, T-2 waits for wave 2
    const r = withDecider(fx, ["auto"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^closed: the run is closed \(complete\)/);
    const st = await fx.status();
    assert.equal(st.status, "closed");
    assert.equal(st.outcome, "complete");
    assert.deepEqual(st.tasks.map((t) => t.status), ["done", "done"]);
    assert.equal(st.waves.length, 2);
    assert.deepEqual(st.waves.map((w) => w.gate.status), ["OPEN", "OPEN"]);
    // the dispatcher itself took only mechanical steps (it routed wave 2 by itself once the first gate was recorded)
    const tools = toolsOf(r.log);
    assert.ok(tools.every((t) => ALLOWED.has(t) && !FORBIDDEN.includes(t)), tools.join(","));
    assert.equal(tools.filter((t) => t === "route_wave").length, 1);
    assert.equal(tools.filter((t) => t === "assign_lane_iteration").length, 2);
    // the sessions: a gate, a gate, the close; each in the repo, on the dispatcher's state dir, with Bash allowed to run as long as the session
    const sessions = deciderLog(fx);
    assert.deepEqual(sessions.map((x) => [x.n, x.kind, x.tool]), [[1, "gate", "open_wave_gate"], [2, "gate", "open_wave_gate"], [3, "close", "close_impl_run"]]);
    for (const x of sessions) {
      assert.equal(x.cwd, fs.realpathSync(fx.repo));
      assert.equal(x.state_dir, process.env.REVIEW_TRACKER_STATE_DIR);
      assert.equal(x.run, fx.id);
      assert.equal(x.bash_max, "3600000");
      assert.deepEqual(x.argv, [path.join(fx.runDir, `decider-${x.n}.prompt.md`)]);
    }
    // dispatch.log: a start row and an end row per session, with the exit code, the duration and the stop before and after
    const rows = deciderRows(r.log);
    assert.deepEqual(rows.map((e) => e.args.event), ["start", "end", "start", "end", "start", "end"]);
    const ends = deciderRows(r.log, "end");
    assert.deepEqual(ends.map((e) => e.exit), [0, 0, 0]);
    assert.ok(ends.every((e) => e.outcome === "exit 0" && typeof e.duration_ms === "number" && e.duration_ms >= 0));
    assert.deepEqual(ends.map((e) => /^[a-z_]+/.exec(e.args.stop_before)[0]), ["gate", "gate", "close"]);
    assert.match(ends[0].args.stop_after, /^mechanical: route_wave/);
    assert.match(ends[1].args.stop_after, /^close: close_impl_run needs a decision/);
    assert.match(ends[2].args.stop_after, /^closed: the run is closed \(complete\)/);
    assert.equal(deciderRows(r.log, "start")[0].args.log, path.join(fx.runDir, "decider-1.log"));
    // its stdout is kept per session; so is its prompt
    for (const n of [1, 2, 3]) assert.match(fs.readFileSync(path.join(fx.runDir, `decider-${n}.log`), "utf8"), new RegExp(`fake decider session ${n} \\(auto\\)`));
    const prompt = fs.readFileSync(path.join(fx.runDir, "decider-1.prompt.md"), "utf8");
    assert.match(prompt, /^You are a headless decider/);
    assert.equal(fs.realpathSync(st.repo), fs.realpathSync(fx.repo));
    assert.equal(fs.realpathSync(st.plan_path), fs.realpathSync(path.join(root, "full.plan.md")));
    for (const part of [`Run: ${fx.id}`, `(repo ${st.repo})`, `Plan: ${st.plan_path}`, `Run output dir: ${fx.runDir}`, "Kind: gate", "spec-workflow:spec-ralph", "Unattended runs", '"tool": "open_wave_gate"', "never call create_impl_run"])
      assert.ok(prompt.includes(part), `the prompt lacks: ${part}`);
    assert.ok(!exists(path.join(fx.runDir, "dispatch.lock")));
    assert.match(r.out, /closed: the run is closed \(complete\).* action\(s\) taken, 3 decider session\(s\)/);
  });

  await test("replan handled by the decider: the next assignment carries its operator_note and the dispatcher launches the worker the session assigned", async () => {
    const fx = await scenario("replan-decider", { verdicts: { "T-1": ["PARTIAL", "PARTIAL", "FIXED"] } });
    await fx.route(["T-1"]);
    const r = withDecider(fx, ["auto"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^closed: the run is closed \(complete\)/);
    assert.deepEqual(deciderLog(fx).map((x) => [x.kind, x.tool]), [["replan", "assign_lane_iteration"], ["gate", "open_wave_gate"], ["close", "close_impl_run"]]);
    const lane = fx.state().lanes[0];
    assert.equal(lane.iterations, 3);
    assert.equal(lane.operator_notes.length, 1);
    assert.equal(lane.operator_notes[0].iter, 3);
    assert.match(lane.operator_notes[0].text, /^RULE \(fake decider\): 2 findings, outputs .*attest-1\.out\.md,.*attest-2\.out\.md$/);
    assert.match(fs.readFileSync(path.join(fx.runDir, "lanes", "L-1", "iter-3", "prompt.md"), "utf8"), /## Operator guidance for this assignment\nRULE \(fake decider\)/);
    // the session assigned iteration 3 and left it: the dispatcher launched it (a launch row), once; it did not assign it itself
    assert.deepEqual(deciderRows(r.log, "launch").map((e) => e.args.what), ["L-1 iteration"]);
    assert.match(deciderRows(r.log, "launch")[0].outcome, /^ok: launched, pid \d+$/);
    assert.equal(toolsOf(r.log).filter((t) => t === "assign_lane_iteration").length, 2);
    assert.equal(intervals(fx).length, 3, "three executor runs: none twice");
    assert.equal(fx.attestCount(), 3);
    // the prompt of the replan session names the findings and the files to read
    const prompt = fs.readFileSync(path.join(fx.runDir, "decider-1.prompt.md"), "utf8");
    assert.match(prompt, /Kind: replan/);
    assert.match(prompt, /replan \(from impl_status; read each output_file\):/);
    assert.match(prompt, /attest-1\.out\.md/);
    assert.match(prompt, /attest-2\.out\.md/);
    assert.match(prompt, /operator_note/);
    assert.match(deciderRows(r.log, "end")[0].args.stop_after, /^mechanical: record_lane_iteration|^waiting/, "the lane the session assigned is running or about to be recorded");
  });

  await test("replan on a task that came back as returned is pending at route_wave: the session routes it, then assigns it in the new wave with the rule", async () => {
    // lane_iter_cap 2: two PARTIAL verdicts return the task to routing, so its next route_wave is the replan decision
    const fx = await scenario("replan-returned", { verdicts: { "T-1": ["PARTIAL", "PARTIAL", "FIXED"] }, create: { lane_iter_cap: 2 } });
    await fx.route(["T-1"]);
    const r = withDecider(fx, ["auto"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^closed: the run is closed \(complete\)/);
    const sessions = deciderLog(fx);
    const replan = sessions.find((x) => x.kind === "replan");
    assert.ok(replan, JSON.stringify(sessions.map((x) => [x.kind, x.tool])));
    assert.equal(replan.tool, "route_wave");
    const st = fx.state();
    assert.equal(st.lanes.length, 2, "a fresh lane in the new wave");
    assert.equal(st.lanes[0].operator_notes ?? 0, 0);
    assert.equal(st.lanes[1].operator_notes.length, 1);
    assert.match(st.lanes[1].operator_notes[0].text, /^RULE \(fake decider\)/);
    assert.equal(st.tasks[0].status, "done");
    assert.deepEqual(deciderRows(r.log, "launch").map((e) => e.args.what), ["L-2 iteration"]);
  });

  await test("a pause made while a decider session runs: the worker the session assigned is not launched", async () => {
    const fx = await scenario("pause-during-session", { verdicts: { "T-1": ["PARTIAL", "PARTIAL", "FIXED"] } });
    await fx.route(["T-1"]);
    const r = withDecider(fx, ["auto-pause"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^paused: operator paused while the session ran/);
    assert.deepEqual(deciderRows(r.log, "launch"), [], "nothing launched after the pause");
    assert.equal(deciderRows(r.log, "launch_skipped").length, 1);
    assert.equal(deciderLog(fx).length, 1, "no second session");
  });

  await test("--no-decider keeps today's stops: a gate and a replan end it with exit 0, whatever --decider and the environment say", async () => {
    const fx = await scenario("no-decider", { verdicts: { "T-1": ["PARTIAL", "PARTIAL", "FIXED"] } });
    await fx.route(["T-1"]);
    const r = dispatch(fx, ["--decider", FAKE_TEMPLATE]); // dispatch() adds --no-decider
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^replan: assign_lane_iteration needs a decision/);
    assert.deepEqual(deciderLog(fx), []);
    assert.deepEqual(deciderRows(r.log), []);
    assert.deepEqual(fs.readdirSync(fx.runDir).filter((f) => /^decider-/.test(f)), []);
    assert.doesNotMatch(r.out, /decider session/);
    const dry = dispatch(fx, ["--dry-run"]);
    assert.match(dry.out, /^would stop: replan:/m);
    assert.doesNotMatch(dry.out, /would run the decider/);
    // --once never starts a decider either: a tick does mechanical work only
    const once = dispatch(fx, ["--once", "--decider", FAKE_TEMPLATE], { decider: true });
    assert.equal(once.code, 0, `${once.out}${once.err}`);
    assert.match(once.stop.reason, /^replan:/);
    assert.deepEqual(deciderLog(fx), []);
  });

  await test("what is the operator's does not reach the decider: a pause, a remote hold, a revoked authorization, the wave cap", async () => {
    // a pause
    const p = await scenario("hard-pause");
    await p.route(["T-1"]);
    await call("pause_impl_run", { run_id: p.id, reason: "operator break" });
    const paused = withDecider(p, ["auto"]);
    assert.equal(paused.code, 0, `${paused.out}${paused.err}`);
    assert.match(paused.stop.reason, /^paused: operator break/);
    assert.deepEqual(deciderLog(p), []);
    // a remote hold (a ref moved: only a person can say who published)
    const h = await scenario("hard-remote");
    await h.route(["T-1"]);
    const patched = h.state(); patched.remote_incidents = [{ id: "RI-1", classification: "possible_publication", observed_at: new Date().toISOString() }]; write(h.run.state_file, patched);
    assert.equal((await h.status()).next_actions[0].tool, "resolve_remote_hold");
    const hold = withDecider(h, ["auto"]);
    assert.equal(hold.code, 0, `${hold.out}${hold.err}`);
    assert.match(hold.stop.reason, /^remote_hold: resolve_remote_hold needs a decision/);
    assert.deepEqual(deciderLog(h), []);
    assert.deepEqual(toolsOf(hold.log), []);
    // unattended revoked
    const u = await scenario("hard-unattended", { unattended: false });
    await u.route(["T-1"]);
    const revoked = withDecider(u, ["auto"]);
    assert.equal(revoked.code, 3, `${revoked.out}${revoked.err}`);
    assert.match(revoked.stop.reason, /^not_authorized/);
    assert.deepEqual(deciderLog(u), []);
    // the wave cap: the gate of the last wave is a decision (one session), the close as wave_cap is not
    const c = await scenario("hard-wave-cap", { steps: 2, maxLanes: 1, create: { wave_cap: 1 } });
    await c.route(["T-1", "T-2"]);
    const capped = withDecider(c, ["auto"]);
    assert.equal(capped.code, 0, `${capped.out}${capped.err}`);
    assert.match(capped.stop.reason, /^close: close_impl_run needs a decision \(.*outcome=wave_cap/);
    assert.equal((await c.status()).status, "open", "the run was not closed");
    assert.deepEqual(deciderLog(c).map((x) => x.kind), ["gate"], "one session, for the gate; none for the close");
    assert.deepEqual(capped.stop.next_actions.map((a) => [a.tool, a.args.outcome]), [["close_impl_run", "wave_cap"]]);
  });

  await test("plan hold: pauses the run and starts no decider", async () => {
    const deviates = "packet counting instead of masterBox()";
    const fx = await scenario("plan-hold", { create: { plan_adherence: true }, planLine: `PLAN: DEVIATES — ${deviates}` });
    await fx.route(["T-1"]);
    const r = withDecider(fx, ["auto"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    const st = await fx.status();
    const lane = st.lanes[0];
    assert.equal(lane.status, "held", JSON.stringify(lane));
    assert.match(r.stop.reason, /^plan_hold: answer_plan_hold needs a decision/);
    assert.ok(r.stop.next_actions.some((a) => a.tool === "answer_plan_hold" && a.args.lane_id === lane.id), JSON.stringify(r.stop.next_actions));
    assert.equal(st.status, "open");
    assert.ok(st.pause, "the run is paused");
    assert.ok(st.pause.reason.startsWith(`plan hold on ${lane.id}: `), st.pause.reason);
    assert.ok(st.pause.reason.includes(deviates), st.pause.reason);
    assert.deepEqual(deciderLog(fx), [], "no decider session was started");
    assert.deepEqual(deciderRows(r.log), []);
    assert.ok(!exists(path.join(fx.runDir, "decider-1.prompt.md")) && !exists(path.join(fx.runDir, "decider-1.log")));
    assert.ok(!toolsOf(r.log).includes("answer_plan_hold"), JSON.stringify(toolsOf(r.log)));
    assert.deepEqual(toolsOf(r.log).filter((t) => !ALLOWED.has(t)), ["pause_impl_run"]);
    assert.ok(fx.state().lanes[0].plan_hold?.reason.includes(deviates), "the hold is still unanswered");
    assert.ok(DENIED_TOOLS.includes("mcp__plugin_spec-workflow_review-tracker__answer_plan_hold"));
    assert.ok(ALLOWED_TOOLS.includes("mcp__plugin_spec-workflow_review-tracker__*"), "the tracker wildcard is what the denial has to beat");
  });

  await test("plan hold under ask_timeout: the dispatcher waits the time, sends the lane back to the plan and never pauses", async () => {
    const deviates = "packet counting instead of masterBox()";
    const fx = await scenario("plan-hold-timeout", { create: { plan_adherence: true, hold_policy: "ask_timeout", hold_timeout_sec: 5, lane_iter_cap: 1 }, planLine: `PLAN: DEVIATES — ${deviates}` });
    await fx.route(["T-1"]);
    const r = withDecider(fx, ["noop", "noop"]);
    const lane = fx.state().lanes[0];
    assert.equal(lane.plan_hold, undefined, `${r.out}${r.err}`);
    const answer = lane.history.find((h) => h.plan_hold_answer);
    assert.equal(answer.plan_hold_answer, "back_to_plan");
    assert.equal(answer.decision_ref, "hold_policy ask_timeout, no operator answer in 5 s");
    const held = lane.history.find((h) => h.plan_hold);
    assert.ok(held, "it was held first");
    const rows = r.log.filter((x) => x.tool === "answer_plan_hold");
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.deepEqual(rows[0].args, { lane_id: lane.id, timed_out: true });
    assert.ok(!r.log.some((x) => x.tool === "pause_impl_run" && /plan hold/.test(x.args?.reason ?? "")), "no pause for the hold");
    assert.equal(fx.state().tasks[0].accepted_deviations, undefined);
  });

  await test("two sessions in a row that leave the same decision pending pause the run and exit 2 (a failing session counts as a try)", async () => {
    const fx = await scenario("no-progress");
    await fx.route(["T-1"]);
    const r = withDecider(fx, ["fail", "noop"]);
    assert.equal(r.code, 2, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^no_progress: dispatcher: 2 decider session\(s\) in a row changed nothing on gate \(gate: open_wave_gate/);
    assert.match(r.err, /stopped, no_progress/);
    assert.deepEqual(deciderLog(fx).map((x) => x.mode), ["fail", "noop"], "two tries, never a third");
    assert.deepEqual(deciderRows(r.log, "end").map((e) => [e.exit, e.outcome]), [[3, "exit 3"], [0, "exit 0"]]);
    assert.ok(exists(path.join(fx.runDir, "decider-2.log")) && !exists(path.join(fx.runDir, "decider-3.log")));
    const st = await fx.status();
    assert.match(st.pause.reason, /^dispatcher: 2 decider session\(s\) in a row changed nothing on gate/);
    assert.equal(st.status, "open");
    assert.ok(toolsOf(r.log).includes("pause_impl_run"));
    assert.ok(!exists(path.join(fx.runDir, "dispatch.lock")));
    // the paused run is then the operator's: a restarted dispatcher stops at the pause without a session
    const again = withDecider(fx, ["auto"]);
    assert.equal(again.code, 0, `${again.out}${again.err}`);
    assert.match(again.stop.reason, /^paused: dispatcher: 2 decider session/);
    assert.equal(deciderLog(fx).length, 2);
  });

  await test("a session that pauses the run stops the dispatcher cleanly (exit 0, the reason is its own)", async () => {
    const fx = await scenario("decider-pause");
    await fx.route(["T-1"]);
    const r = withDecider(fx, ["pause"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.match(r.stop.reason, /^paused: fake decider cannot go on/);
    assert.equal(deciderLog(fx).length, 1);
    assert.match(deciderRows(r.log, "end")[0].args.stop_after, /^paused: fake decider cannot go on/);
  });

  await test("a session that outlives --decider-timeout-sec is killed with its process group; the budget then ends the run of the dispatcher", async () => {
    const fx = await scenario("timeout");
    await fx.route(["T-1"]);
    const r = withDecider(fx, ["hang"], ["--decider-timeout-sec", "4", "--max-decisions", "1"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    const [parent, child] = fs.readFileSync(path.join(fx.dir, "hang.pids"), "utf8").trim().split(" ").map(Number);
    assert.ok(parent > 0 && child > 0 && !alive(parent) && !alive(child), "the session and the child it left behind are both dead");
    const end = deciderRows(r.log, "end")[0];
    assert.equal(end.outcome, "timeout: killed after 4s");
    assert.ok(end.duration_ms >= 3900 && end.duration_ms < 30000, `duration ${end.duration_ms}`);
    assert.match(r.stop.reason, /^max_decisions: 1 decider session\(s\) already used for this run \(limit 1\); pending: gate: open_wave_gate/);
    assert.ok(!exists(path.join(fx.runDir, "decider-2.log")));
  });

  await test("a stop signal during a session kills the session and its process group before the dispatcher exits (no orphan session)", async () => {
    const fx = await scenario("sigterm-session");
    await fx.route(["T-1"]);
    fx.env.FAKE_DECIDER_MODES = JSON.stringify(["hang"]);
    const d = dispatchAsync(fx, ["--decider", FAKE_TEMPLATE], { decider: true });
    await waitFor(() => exists(path.join(fx.dir, "hang.pids")), "the session to start", 120000);
    d.child.kill("SIGTERM");
    const r = await d.done;
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.equal(r.stop.reason, "signal: SIGTERM");
    const [parent, child] = fs.readFileSync(path.join(fx.dir, "hang.pids"), "utf8").trim().split(" ").map(Number);
    assert.ok(!alive(parent) && !alive(child), "the session and its child are dead");
    assert.match(deciderRows(r.log, "end")[0].outcome, /^stopped: SIGTERM/);
    assert.ok(!exists(path.join(fx.runDir, "dispatch.lock")));
    assert.deepEqual(deciderRows(r.log, "launch"), [], "a stopped dispatcher launches nothing more");
  });

  await test("a decider whose program is not on PATH is refused at the start (exit 2), before the run is touched", async () => {
    const fx = await scenario("no-program");
    await fx.route(["T-1"]);
    const custom = dispatch(fx, ["--decider", "no-such-decider-xyz {run_id}"], { decider: true });
    assert.equal(custom.code, 2, `${custom.out}${custom.err}`);
    assert.match(custom.err, /the decider command starts with `no-such-decider-xyz`, which is not on PATH/);
    assert.equal(custom.stop, null);
    assert.deepEqual(custom.log, []);
    // PATH is an empty directory (never /usr/bin: a real claude there would pass the check and start a session), SPEC_RALPH_DECIDER is empty
    // so the default command is the one checked; the dispatcher and its server are started by absolute path, the check uses /bin/sh
    fs.mkdirSync(path.join(root, "empty-bin"), { recursive: true });
    const byDefault = dispatch(fx, [], { decider: true, env: { PATH: path.join(root, "empty-bin"), SPEC_RALPH_DECIDER: "" } });
    assert.equal(byDefault.code, 2, `${byDefault.out}${byDefault.err}`);
    assert.match(byDefault.err, /starts with `claude`, which is not on PATH/);
    assert.equal(byDefault.stop, null);
    assert.deepEqual(byDefault.log, []);
    // --dry-run and --no-decider need no program
    assert.equal(dispatch(fx, ["--dry-run", "--decider", "no-such-decider-xyz"], { decider: true }).code, 0);
    assert.equal(dispatch(fx, ["--dry-run"]).code, 0);
    assert.deepEqual(toolsOf(readLog(fx)), []);
  });

  await test("--max-decisions counts the sessions of the run (decider-<n>.log), also across dispatchers, and the next one numbers on from there", async () => {
    const fx = await scenario("max-decisions", { steps: 2, maxLanes: 1 });
    await fx.route(["T-1", "T-2"]);
    const first = withDecider(fx, ["auto"], ["--max-decisions", "1"]);
    assert.equal(first.code, 0, `${first.out}${first.err}`);
    assert.match(first.stop.reason, /^max_decisions: 1 decider session\(s\) already used for this run \(limit 1\); pending: gate: open_wave_gate/);
    assert.deepEqual(deciderLog(fx).map((x) => x.n), [1]);
    assert.equal((await fx.status()).waves.length, 2, "the dispatcher went on with the mechanical work after the session, to the next gate");
    const second = withDecider(fx, ["auto"], ["--max-decisions", "1"]);
    assert.equal(second.code, 0);
    assert.match(second.stop.reason, /^max_decisions: 1 decider session\(s\) already used/, "a restart does not start the count again");
    assert.deepEqual(deciderLog(fx).map((x) => x.n), [1]);
    const third = withDecider(fx, ["auto"], ["--max-decisions", "3"]);
    assert.equal(third.code, 0, `${third.out}${third.err}`);
    assert.match(third.stop.reason, /^closed: the run is closed \(complete\)/);
    assert.deepEqual(deciderLog(fx).map((x) => x.n), [1, 2, 3]);
    assert.ok(exists(path.join(fx.runDir, "decider-3.log")));
    const usage = spawnSync(process.execPath, [DISPATCH, "--run", fx.id, "--max-decisions", "0"], { encoding: "utf8" });
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /--max-decisions needs a positive integer/);
  });

  await test("a lane to reset is the decider's: it resets it and assigns it again, the dispatcher launches the lane", async () => {
    const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
    const fx = await scenario("decider-lane");
    await fx.route(["T-1"]);
    await call("assign_lane_iteration", { run_id: fx.id, task_id: "T-1" });
    const st0 = fx.state(); st0.lanes[0].assigned_at = ago(10); write(fx.run.state_file, st0); // a worker that never started
    const r = withDecider(fx, ["auto"], ["--max-decisions", "1"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.deepEqual(deciderLog(fx).map((x) => [x.kind, x.tool]), [["lane_failed", "reset_lane"]]);
    assert.match(deciderRows(r.log, "end")[0].args.stop_after, /^(mechanical: |waiting)/);
    assert.deepEqual(deciderRows(r.log, "launch").map((e) => e.args.what), ["L-1 iteration"], "the dispatcher launched what the session assigned");
    assert.deepEqual(toolsOf(r.log).slice(0, 2), ["record_lane_iteration", "assign_lane_attest"], "and went on from there");
    assert.match(r.stop.reason, /^max_decisions: 1 decider session/, "to the next decision: the gate");
    assert.equal((await fx.status()).tasks[0].status, "done");
    assert.equal(intervals(fx).length, 1, "the executor ran once");
  });

  await test("a failed wave merge is the decider's: it assigns it again, the dispatcher launches the command it left and records the merge", async () => {
    const fx = await scenario("decider-merge");
    await fx.route(["T-1"]);
    assert.equal(dispatch(fx, ["--max-actions", "4"]).code, 0);
    const merge = await call("assign_wave_merge", { run_id: fx.id });
    write(merge.result_path, { wave: 1, error: "boom" }); // the merge as a whole failed
    const r = withDecider(fx, ["auto"], ["--max-decisions", "1"]);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    assert.deepEqual(deciderLog(fx).map((x) => [x.kind, x.tool]), [["merge_failed", "assign_wave_merge"]]);
    assert.deepEqual(deciderRows(r.log, "launch").map((e) => e.args.what), ["wave merge"]);
    assert.ok(toolsOf(r.log).includes("record_wave_merge"));
    assert.equal(fx.state().waves[0].merge.merged.length, 1);
    assert.match(r.stop.reason, /^max_decisions: 1 decider session\(s\) already used.*pending: gate:/);
  });

  await test("a worker launched before a session is never launched again by it (only what a session assigned and left is)", async () => {
    const fx = await scenario("adopt-fresh", { holdExec: true });
    await fx.route(["T-1"]);
    // an iteration assigned and launched before any session (not the session's): nothing of it is launched again
    const a = await call("assign_lane_iteration", { run_id: fx.id, task_id: "T-1" });
    launchByHand(a.command, fx.env);
    await waitFor(() => exists(path.join(a.out_dir, "lane.pid")), "lane.pid");
    const wait = dispatchAsync(fx, ["--decider", FAKE_TEMPLATE, "--max-decisions", "1"], { decider: true });
    await waitFor(() => readLog(fx).some((e) => e.tool === "dispatch" && e.args.event === "start"), "the dispatcher to start"); // while the lane is held
    fx.release("exec");
    const r = await wait.done;
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    const recorded = r.log.findIndex((e) => e.tool === "record_lane_iteration");
    assert.ok(recorded >= 0, "the finished lane was recorded");
    assert.deepEqual(deciderRows(r.log.slice(0, recorded)), [], "a running lane is waited for, not a decision: no session before the record");
    assert.equal(intervals(fx).length, 1, "the executor ran once");
    assert.deepEqual(deciderRows(r.log, "launch"), []);
  });

  // ------------------------------------------------------------------------------------------------------------ the default command

  await test("the default decider command is built from real claude flags: the argv the dispatcher would run, checked against `claude --help`", async () => {
    const vars = { prompt_file: "/run/decider-4.prompt.md", run_id: "run 1", output_dir: "/repo/.spec-ralph/abcd1234", plan_dir: "/repo/.claude/specs", plugin_dir: "/plugin root", cwd: "/repo", state_dir: "/state", n: 4 };
    const argvOf = (template) => {
      // the real shell parses the command: `claude` becomes a printer of its argv, the stdin redirect is checked apart
      const redirect = / < (\S+)$/.exec(expandTemplate(template, vars));
      assert.ok(redirect && redirect[1] === vars.prompt_file, "the prompt reaches claude on stdin");
      const command = expandTemplate(template, vars).replace(/ < \S+$/, "").replace(/^CLAUDE_CODE_SUBAGENT_MODEL=claude-haiku-5-5 claude /, `${shq(process.execPath)} -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- `);
      return JSON.parse(spawnSync("/bin/sh", ["-c", command], { encoding: "utf8" }).stdout);
    };
    assert.match(defaultTemplate(), /^CLAUDE_CODE_SUBAGENT_MODEL=claude-haiku-5-5 claude -p --model claude-opus-5-6 --effort medium /);
    assert.deepEqual(argvOf(defaultTemplate()), [
      "-p", "--model", "claude-opus-5-6", "--effort", "medium", "--plugin-dir", "/plugin root", "--permission-mode", "dontAsk", "--permission-prompts", "none",
      "--allowedTools", ...ALLOWED_TOOLS, "--disallowedTools", ...DENIED_TOOLS,
      "--add-dir", "/repo/.spec-ralph/abcd1234", "/repo/.claude/specs", "--output-format", "stream-json", "--verbose",
    ]);
    assert.ok(ALLOWED_TOOLS.includes("mcp__plugin_spec-workflow_review-tracker__*") && ALLOWED_TOOLS.includes("Bash") && !ALLOWED_TOOLS.includes("AskUserQuestion"));
    assert.ok(DENIED_TOOLS.includes("AskUserQuestion") && DENIED_TOOLS.includes("Bash(git push *)"));
    assert.deepEqual(argvOf(defaultTemplate({ budgetUsd: 12.5 })).slice(-2), ["--max-budget-usd", "12.5"]);
    assert.ok(ALLOWED_TOOLS.includes("Agent"), "subagents are allowed, on the forced Haiku model");
    // every flag of the command is one the installed CLI lists (no session is started: --help)
    const flags = [...new Set(argvOf(defaultTemplate({ budgetUsd: 1 })).filter((x) => /^--[A-Za-z-]+$/.test(x)))];
    assert.ok(flags.length >= 10);
    if (REAL_CLAUDE) {
      const help = spawnSync(REAL_CLAUDE, ["--help"], { encoding: "utf8", timeout: 60000 }).stdout;
      assert.ok(help.includes("--output-format"), `claude --help looks wrong: ${help.slice(0, 200)}`);
      for (const flag of flags) assert.ok(help.includes(flag), `claude --help does not list ${flag}`);
    } else console.log("  (no claude on PATH: the flags were not checked against its --help)");
    // placeholders: only the known ones; a typo is a usage error, shell variables are left alone
    assert.deepEqual(PLACEHOLDERS, ["prompt_file", "run_id", "output_dir", "plan_dir", "plugin_dir", "cwd", "state_dir", "n"]);
    assert.equal(expandTemplate("run {run_id} ${HOME} {n}", vars), "run 'run 1' ${HOME} 4");
    assert.throws(() => expandTemplate("x {prompt}", vars), /unknown placeholder \{prompt\}/);
  });

  await test("--dry-run prints the decider command for a decision; --decider beats SPEC_RALPH_DECIDER beats the default; --no-decider wins; a typo is a usage error", async () => {
    const fx = await scenario("dry-decider");
    await fx.route(["T-1"]);
    assert.equal(dispatch(fx).code, 0); // to the gate
    assert.equal((await fx.status()).next_actions[0].tool, "open_wave_gate");
    const dry = (args, env = {}) => dispatch(fx, ["--dry-run", ...args], { decider: true, env });
    const byDefault = dry([], { SPEC_RALPH_DECIDER: "" }); // empty: the default command
    assert.equal(byDefault.code, 0, `${byDefault.out}${byDefault.err}`);
    assert.match(byDefault.out, /^would run the decider for gate: open_wave_gate needs a decision \(.*\) \(session 1 of at most 30\): CLAUDE_CODE_SUBAGENT_MODEL=claude-haiku-5-5 claude -p --model claude-opus-5-6 --effort medium --plugin-dir /m);
    assert.ok(byDefault.out.includes(`--plugin-dir ${path.dirname(rt)} `) || byDefault.out.includes(`--plugin-dir ${shq(path.dirname(rt))} `));
    assert.ok(byDefault.out.includes(`--add-dir ${fx.runDir}`) || byDefault.out.includes(`--add-dir ${shq(fx.runDir)}`));
    assert.ok(byDefault.out.trim().endsWith(`< ${path.join(fx.runDir, "decider-1.prompt.md")}`) || byDefault.out.trim().endsWith(`< ${shq(path.join(fx.runDir, "decider-1.prompt.md"))}`));
    assert.match(dry(["--decider-budget-usd", "9"], { SPEC_RALPH_DECIDER: "" }).out, /--max-budget-usd 9 < /);
    assert.equal(dry(["--decider-model", "claude-fable-5-2"], { SPEC_RALPH_DECIDER: "" }).code, 2, "the model is fixed");
    assert.match(dry([], { SPEC_RALPH_DECIDER: "echo env {run_id}" }).out, new RegExp(`: echo env ${fx.id}\\n`));
    assert.match(dry(["--decider", "echo flag {run_id} {n}"], { SPEC_RALPH_DECIDER: "echo env" }).out, new RegExp(`: echo flag ${fx.id} 1\\n`));
    assert.match(dry(["--decider", "echo flag", "--no-decider"]).out, /^would stop: gate: open_wave_gate/m);
    assert.ok(!exists(path.join(fx.runDir, "dispatch.log")) || !readLog(fx).some((e) => e.tool === "decider"), "a dry run starts nothing");
    assert.ok(!exists(path.join(fx.runDir, "decider-1.prompt.md")) && !exists(path.join(fx.runDir, "decider-1.log")));
    const typo = dispatch(fx, ["--decider", "claude -p < {prompt}"], { decider: true });
    assert.equal(typo.code, 2);
    assert.match(typo.err, /unknown placeholder \{prompt\} in the decider command/);
    assert.match(typo.err, /usage: node bin\/dispatch\.mjs/);
    const bad = spawnSync(process.execPath, [DISPATCH, "--run", fx.id, "--decider-timeout-sec", "0"], { encoding: "utf8" });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /--decider-timeout-sec needs a positive number/);
  });

  await test("the prompt names the run, the decision and the way out, and keeps to the unattended rules", async () => {
    const st = { run_id: "r1", output_dir: "/repo/.spec-ralph/r1abcd12", plan_path: "/repo/.claude/specs/x.plan.md", repo: "/repo", wave: 2, wave_cap: 5, gate_run_id: "g1", integration_branch: "spec-ralph/x-r1/integration", next_actions: [{ tool: "record_wave_gate", args: { run_id: "r1" }, mechanical: false, why: "land the gate" }, { tool: "record_lane_attest", args: { lane_id: "L-1" }, mechanical: true, why: "mech" }], replan: [] };
    const p = buildPrompt({ runId: "r1", n: 3, maxDecisions: 30, kind: "gate", reason: "gate: record_wave_gate needs a decision (x)", st, skillPath: "/plugin/skills/spec-ralph/SKILL.md", serverVersion: "1.15.0", cwd: "/repo" });
    for (const part of ["Run: r1 (repo /repo)", "decider session 3 of at most 30", "Kind: gate", "gate run g1", "/plugin/skills/spec-ralph/SKILL.md", "older than 1.15.0", "pause_impl_run", "never ask a question", "Do not run an executor, attester or merge command", "next_action {run_id: g1}"])
      assert.ok(p.includes(part), `the prompt lacks: ${part}`);
    assert.ok(p.includes('"tool": "record_wave_gate"') && !p.includes('"tool": "record_lane_attest"'), "only the decision is listed, not the dispatcher's own work");
    assert.ok(!/[–—]/.test(p), "no em or en dashes");
    for (const kind of ["replan", "lane_failed", "merge_failed", "worker_gone", "close", "idle", "decision", "something-new"])
      assert.match(buildPrompt({ runId: "r1", n: 1, maxDecisions: 2, kind, reason: "x", st: { ...st, replan: kind === "replan" ? [{ task: "T-1", findings: [{ output_file: "/o.md" }] }] : [] }, skillPath: "s", serverVersion: null, cwd: "/repo" }), /What to do\n.{40}/);
  });

  await test("no real session was started by any test: the tripwire and the claude shim were never touched", async () => {
    assert.ok(!exists(TRIPWIRE), exists(TRIPWIRE) ? fs.readFileSync(TRIPWIRE, "utf8") : "");
  });
} finally {
  for (const fx of scenarios) await stopWorkers(fx);
  for (const pid of launched) for (const target of [-pid, pid]) try { process.kill(target, "SIGKILL"); } catch {}
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); // a just-killed worker may still be writing into it
}
console.log(`\n${passed} passed, ${failed} failed`);
if (only && passed + failed === 0) console.log(`no scenario matches ${only}`);
process.exit(failed || (only && passed + failed === 0) ? 1 : 0);
