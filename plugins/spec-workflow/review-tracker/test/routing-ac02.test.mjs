// AC-2 (model-routing plan, step 4): the kill switch and the light path. With SPEC_ROUTING=off set at any moment, or on a light build,
// an executor or attester assignment makes no request, records no decision and its command is today's. Run it through
// `node test/routing-pins.mjs AC-2`. Expected values are the plan's `## Pins` P-2.1 to P-2.4. Builds are created under old rules, as
// test/repro-handover.test.mjs does, in their own temporary git repos; the fake stands in for TypeSafe.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, startLog } from "./routing-fixtures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac02-")));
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
const { tools, setLegacyRules } = await import(path.join(SERVER, "review-tracker.mjs"));
setLegacyRules(true);

const write = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, v);
};
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
// fixed dates: two fixtures built from the same files get the same base commit
const FIXED_DATE = "2026-01-01T00:00:00Z";
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: FIXED_DATE, GIT_COMMITTER_DATE: FIXED_DATE } }).trim();
const call = (name, args) => tools[name].run(args);

const PLAN = `# kill switch plan
> Status: APPROVED by user on 2026-12-03

## Steps

1. **Touch a file.** Files: \`src/a.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |

## Verification

- \`test -f README.md\`
`;
let seq = 0;
// a repo with a plan and a run; `extra` is passed to create_impl_run
const build = async (label, extra = {}) => {
  const name = `${label}-${seq++}`;
  // each fixture has its own directory with the same inner names, so two builds differ only in the temp root
  const repo = path.join(root, name, "repo");
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "fixture@localhost");
  git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  write(path.join(repo, ".gitignore"), ".spec-ralph/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  const planFile = path.join(root, name, "p.plan.md");
  write(planFile, PLAN);
  const run = await call("create_impl_run", { plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, ...extra });
  return { name, repo, run };
};
const stateOf = (b) => read(b.run.state_file);

// the settings of a command: its --model/--effort (attest) or --executor-model/--executor-effort (iteration) values
const settings = (command) => {
  const out = {};
  for (const m of command.matchAll(/\s'?--(executor-model|executor-effort|model|effort)'? '?([A-Za-z0-9._:/-]+)'?(?=\s)/g)) out[m[1]] = m[2];
  return out;
};
// "string-equal commands": run ids, attempt ids and temp roots replaced with fixed tokens
const normal = (b, command) => {
  const st = stateOf(b);
  return command
    .split(st.run_id).join("<RUN>")
    .split(st.run8).join("<RUN8>")
    .split(path.join(root, b.name)).join("<TMP>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<ATTEMPT>");
};

const runCommand = (command, executor = "mkdir -p src && echo 'x' >> src/a.mjs") => {
  const env = { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor };
  delete env.NODE_TEST_CONTEXT; // the lane command is not part of this test run
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env });
  assert.equal(ran.status, 0, ran.stderr);
};
// route_wave and assign the iteration; returns the assignment
const assignIteration = async (b) => {
  await call("route_wave", { run_id: b.run.run_id, candidates: [{ task_id: "T-1" }] });
  return call("assign_lane_iteration", { run_id: b.run.run_id, task_id: "T-1" });
};
// runs an assigned iteration and records it; the lane is then attesting
const finishIteration = async (b, lane) => {
  runCommand(lane.command);
  const rec = await call("record_lane_iteration", { run_id: b.run.run_id, lane_id: lane.lane_id });
  assert.equal(rec.lane_status, "attesting");
};
const assignAttest = (b, lane) => call("assign_lane_attest", { run_id: b.run.run_id, lane_id: lane.lane_id });

test("P-2.1 with SPEC_ROUTING=off a live run shows mode off (kill switch) and its assignments make no request and record no decision", async (t) => {
  resetRouting();
  process.env.SPEC_ROUTING = "off";
  const log = startLog(root);
  const b = await build("p21", { routing: "live" });
  assert.equal(b.run.routing.mode, "off");
  assert.equal(b.run.routing.mode_reason, "kill switch");
  const before = log.count();
  const lane = await assignIteration(b);
  assert.equal(log.count() - before, 0);
  assert.deepEqual(stateOf(b).routing.decisions, []);
  await finishIteration(b, lane);
  const at = await assignAttest(b, lane);
  assert.equal(log.count() - before, 0);
  assert.deepEqual(stateOf(b).routing.decisions, []);
  assert.ok(at.command.includes(" task --read-only "));
  delete process.env.SPEC_ROUTING;
  pinRan(t, "P-2.1");
});

test("P-2.2 the iteration and attest commands under the kill switch are string-equal to those of the same fixture with routing off", async (t) => {
  resetRouting();
  process.env.SPEC_ROUTING = "off";
  const killed = await build("p22k", { routing: "live", attester_model: "gpt-6-luna" });
  const killedLane = await assignIteration(killed);
  await finishIteration(killed, killedLane);
  const killedAttest = await assignAttest(killed, killedLane);
  const killedNormal = { iter: normal(killed, killedLane.command), attest: normal(killed, killedAttest.command) };
  await call("close_impl_run", { run_id: killed.run.run_id, outcome: "aborted" }); // frees its port reservation: the next run gets the same port
  delete process.env.SPEC_ROUTING;
  const off = await build("p22o", { routing: "off", attester_model: "gpt-6-luna" });
  const offLane = await assignIteration(off);
  await finishIteration(off, offLane);
  const offAttest = await assignAttest(off, offLane);
  assert.equal(killedNormal.iter, normal(off, offLane.command));
  assert.equal(killedNormal.attest, normal(off, offAttest.command));
  assert.deepEqual(settings(killedAttest.command), { model: "gpt-6-luna", effort: "medium" });
  assert.deepEqual(settings(killedLane.command), { "executor-effort": "high" });
  pinRan(t, "P-2.2");
});

test("P-2.3 the kill switch is read at every assignment: set after a live request it stops the next one, and deleting it resumes", async (t) => {
  resetRouting();
  const log = startLog(root);
  const live = await build("p23l", { routing: "live" });
  let mark = log.count();
  const lane = await assignIteration(live);
  assert.equal(log.count() - mark, 1);
  await finishIteration(live, lane);
  assert.equal(read(live.run.state_file).routing.decisions.length, 1);
  // the same fixture on an off run: its attest settings are what the killed run must launch with
  const off = await build("p23o", { routing: "off" });
  const offLane = await assignIteration(off);
  await finishIteration(off, offLane);
  const offAttest = await assignAttest(off, offLane);
  process.env.SPEC_ROUTING = "off";
  const shown = call("impl_status", { run_id: live.run.run_id }).routing;
  assert.deepEqual({ mode: shown.mode, reason: shown.mode_reason }, { mode: "off", reason: "kill switch" });
  mark = log.count();
  const killed = await assignAttest(live, lane);
  assert.equal(log.count() - mark, 0);
  assert.deepEqual(settings(killed.command), settings(offAttest.command));
  assert.equal(read(live.run.state_file).routing.decisions.length, 1, "no decision is recorded under the kill switch");
  delete process.env.SPEC_ROUTING;
  mark = log.count();
  await assignAttest(live, lane);
  assert.equal(log.count() - mark, 1);
  assert.equal(read(live.run.state_file).routing.decisions.length, 2);
  assert.equal(read(live.run.state_file).routing.mode, "live", "the saved mode is never rewritten");
  pinRan(t, "P-2.3");
});

test("P-2.4 a light build created live shows mode off (light path), makes no request at any assignment, and its commands are those of a light build with no routing argument", async (t) => {
  resetRouting();
  const log = startLog(root);
  const drive = async (b) => {
    const lane = await assignIteration(b);
    await finishIteration(b, lane);
    const at = await assignAttest(b, lane);
    write(at.output_file, "ATTEST T-1: FIXED — checked the diff and ran it\n");
    await call("record_lane_attest", { run_id: b.run.run_id, lane_id: lane.lane_id });
    const a = await call("assign_wave_merge", { run_id: b.run.run_id });
    runCommand(a.command);
    await call("record_wave_merge", { run_id: b.run.run_id });
    const gate = await call("open_wave_gate", { run_id: b.run.run_id });
    const prompt = path.join(root, `${b.name}-gate.prompt.md`);
    write(prompt, gate.gate_lanes[0].prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "filled"));
    const review = tools.assign_task.run({ run_id: gate.gate_run_id, lane: gate.gate_lanes[0].lane, prompt_file: prompt, output_file: path.join(root, `${b.name}-gate.out.md`), err_file: path.join(root, `${b.name}-gate.err`) });
    return { lane, at, review, gate };
  };
  const commandsOf = (b, d) => [normal(b, d.lane.command), normal(b, d.at.command), normal(b, d.review.command)];
  const routed = await build("p24r", { routing: "live", light: true, attester_model: "gpt-6-luna" });
  assert.equal(routed.run.routing.mode, "off");
  assert.equal(routed.run.routing.mode_reason, "light path");
  const before = log.count();
  const a = await drive(routed);
  assert.equal(log.count() - before, 0, "no request at any assignment");
  assert.deepEqual(stateOf(routed).routing.decisions, []);
  const routedCommands = commandsOf(routed, a);
  await call("close_impl_run", { run_id: routed.run.run_id, outcome: "aborted" }); // frees its port reservation: the next run gets the same port
  const base = await build("p24b", { light: true, attester_model: "gpt-6-luna" });
  const b = await drive(base);
  assert.deepEqual(routedCommands, commandsOf(base, b));
  pinRan(t, "P-2.4");
});
