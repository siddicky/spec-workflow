// Which policy a run is created under, and that it keeps it: v2 only while a run is shadowed (its routed tiers are recorded, its
// workers run the fixed settings), v1 for a live run until routing_policy names v2; a resume keeps the saved policy and refuses
// another; the build's gate run decides under the build's policy. Builds are created under old rules, as routing-ac01 does.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resetRouting } from "./routing-fixtures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-policy-creation-")));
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

const V1 = "routing-policy-v1";
const V2 = "routing-policy-v2";
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, v); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const call = (name, args) => tools[name].run(args);
const PLAN = `# policy plan
> Status: APPROVED by user on 2026-12-05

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
const fixture = () => {
  const name = `b${seq++}`;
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
  return { name, repo, planFile };
};
const args = (f, extra = {}) => ({ plan_path: f.planFile, repo: f.repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, ...extra });
const create = (f, extra) => call("create_impl_run", args(f, extra));
const policyOf = (run) => read(run.state_file).routing.policy_version;

test("a shadowed run is created under v2, a live or unrouted one under v1, and routing_policy overrides either", async () => {
  const cases = [
    [{ routing: "shadow" }, V2],
    [{ routing: "live" }, V1],
    [{ routing: "off" }, V1],
    [{ routing: "live", routing_policy: V2 }, V2],
    [{ routing: "shadow", routing_policy: V1 }, V1],
    [{ routing: "off", routing_policy: V2 }, V2],
    [{}, null], // the default mode decides: checked below against the mode the run took
  ];
  for (const [extra, want] of cases) {
    resetRouting();
    const run = await create(fixture(), extra);
    const saved = read(run.state_file).routing;
    assert.equal(saved.policy_version, want ?? (saved.mode === "shadow" ? V2 : V1), JSON.stringify(extra));
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  }
});

test("a routing_policy no version has is refused, and nothing is created", async () => {
  resetRouting();
  const f = fixture();
  for (const bad of ["routing-policy-v3", "v2", "", 2]) {
    await assert.rejects(() => create(f, { routing: "shadow", routing_policy: bad }), /routing_policy|enum|must be/, String(bad));
  }
  assert.equal(fs.existsSync(path.join(f.repo, ".spec-ralph", "tracker.json")), false);
});

test("a resume keeps the saved policy and refuses another", async () => {
  resetRouting();
  const f = fixture();
  const run = await create(f, { routing: "shadow" });
  assert.equal(policyOf(run), V2);
  const again = await create(f, { routing: "shadow" });
  assert.equal(again.run_id, run.run_id);
  assert.equal((await create(f, { routing: "shadow", routing_policy: V2 })).run_id, run.run_id);
  await assert.rejects(() => create(f, { routing: "shadow", routing_policy: V1 }), /routing_policy cannot change on resume/);
  assert.equal(policyOf(run), V2, "the refusal changed nothing");
  await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
});

test("a run saved before policies were executable (version v1 stored, or none) resumes as v1", async () => {
  resetRouting();
  const f = fixture();
  const run = await create(f, { routing: "live" });
  const st = read(run.state_file);
  delete st.routing.policy_version; // as an older tracker that stored nothing
  write(run.state_file, JSON.stringify(st));
  assert.equal((await create(f, { routing: "live" })).run_id, run.run_id);
  await assert.rejects(() => create(f, { routing: "live", routing_policy: V2 }), /cannot change on resume/);
  assert.equal((await create(f, { routing: "live", routing_policy: V1 })).run_id, run.run_id);
  await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
});

// one wave to the gate: T-1 iterated, attested FIXED, merged; then open_wave_gate creates the gate run
async function gateOf(f, extra) {
  resetRouting();
  const run = await create(f, extra);
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  const env = { ...process.env, SPEC_RALPH_EXECUTOR_CMD: "mkdir -p src && echo x >> src/a.mjs" };
  delete env.NODE_TEST_CONTEXT;
  assert.equal(spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", timeout: 120000, env }).status, 0);
  await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  write(at.output_file, "ATTEST T-1: FIXED — checked the diff and ran it\n");
  await call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  const m = await call("assign_wave_merge", { run_id: run.run_id });
  assert.equal(spawnSync("/bin/sh", ["-c", m.command], { encoding: "utf8", timeout: 120000 }).status, 0);
  await call("record_wave_merge", { run_id: run.run_id });
  const gate = await call("open_wave_gate", { run_id: run.run_id });
  const index = read(path.join(process.env.REVIEW_TRACKER_STATE_DIR, "runs-index.json"));
  const gateState = read(index[gate.gate_run_id].state_path);
  return { run, gate, gateRouting: gateState.routing };
}

test("the gate run decides under the policy of its build, whatever the default for its mode would be", async () => {
  for (const [extra, want] of [[{ routing: "shadow" }, V2], [{ routing: "shadow", routing_policy: V1 }, V1], [{ routing: "live" }, V1], [{ routing: "live", routing_policy: V2 }, V2]]) {
    const { run, gateRouting } = await gateOf(fixture(), extra);
    assert.equal(policyOf(run), want, JSON.stringify(extra));
    assert.equal(gateRouting.policy_version, want, `gate of ${JSON.stringify(extra)}`);
    assert.equal(gateRouting.mode, extra.routing);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  }
});
