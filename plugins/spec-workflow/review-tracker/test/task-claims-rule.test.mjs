// A task with no check of its own (its step is covered only by an acceptance criterion that several steps deliver) needs a
// receipt named after the task when its lane is recorded. Creation used to ask for one only for a step no criterion names, so a
// plan could be accepted whose lane could never be recorded. A new build now asks for the task's claim at creation (a runtime
// check, a manual procedure or an `unprovable` reason); a run created before the rule resumes under the rule it was created with.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, checkFor, execRules, drivers, read, write, refused } from "./helpers/realign.mjs";

const root = tmpRoot("rt-task-claims-");
const stateDir = path.join(root, "state");
const home = path.join(root, "home");
fs.mkdirSync(home);
Object.assign(process.env, {
  HOME: home,
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
});
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools } = await import("../server/review-tracker.mjs");
const driver = drivers(tools);
const call = driver.call;

// two steps, one criterion that both deliver: neither task has a local check
const PLAN = `# fixture plan
> Status: APPROVED by user on 2026-11-20

## Steps

1. **Add file 1.** Files: \`src/f1.txt\`.
   Depends on: none
2. **Add file 2.** Files: \`src/f2.txt\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1, 2 | [static_assertion] [new] \`test -f src/f1.txt\` |
`;
let n = 0;
function setup() {
  const dir = path.join(root, `s${++n}`);
  fs.mkdirSync(dir);
  const docker = installFakeDocker(dir, { exec: execRules(["AC-1", "T-1", "T-2"]) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const plan = path.join(dir, "build.plan.md");
  write(plan, PLAN);
  return { dir, repo, plan, docker };
}
const runtimeWith = (claims) => ({ checks: Object.fromEntries(claims.map((c) => [c, checkFor(c)])) });
const create = (s, runtime, extra = {}) => createNewRulesBuild(tools, s.dir, { repo: s.repo, plan: s.plan, runtime, ...extra });

test("creation names the claim of each task that has no check of its own", async () => {
  const s = setup();
  const why = await refused(create(s, runtimeWith(["AC-1"])));
  assert.match(why, /runtime check missing for T-1/);
  assert.match(why, /runtime check missing for T-2/);
  assert.doesNotMatch(why, /runtime check missing for AC-1/);
});

test("a runtime check, or an unprovable reason, for each of those tasks is accepted, and the lane records and is attested", async () => {
  const s = setup();
  const run = await create(s, runtimeWith(["AC-1", "T-1"]), { unprovable: { "T-2": "its file is checked by AC-1 once step 1 lands" } });
  assert.equal(read(run.state_file).task_claims, 1, "the rule is stamped on the run");
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  for (const [task, file] of [["T-1", "src/f1.txt"], ["T-2", "src/f2.txt"]]) {
    const it = await driver.iterate(run, task, `mkdir -p src && echo x > ${file}`);
    assert.equal(it.rec.lane_status, "attesting", `${task}: ${JSON.stringify(it.rec)}`);
    const done = await driver.attest(run, it.lane.lane_id, task, "FIXED");
    assert.ok(done, task);
    assert.equal(read(run.state_file).tasks.find((t) => t.id === task).status, "done");
  }
});

test("an unprovable reason may name such a task's claim", async () => {
  const s = setup();
  const run = await create(s, runtimeWith(["AC-1"]), { unprovable: { "T-1": "covered by AC-1", "T-2": "covered by AC-1" } });
  assert.deepEqual(Object.keys(read(run.state_file).proof_reasons).sort(), ["T-1", "T-2"]);
});

test("a run created before the rule resumes as it did: its tasks are not asked for claims, with coverage required or not", async () => {
  const s = setup();
  const run = await create(s, runtimeWith(["AC-1", "T-1", "T-2"]));
  const st = read(run.state_file);
  delete st.task_claims; // a run of before the rule
  delete st.runtime.checks["T-1"];
  delete st.runtime.checks["T-2"];
  write(run.state_file, st);
  const resumed = await call("create_impl_run", { plan_path: s.plan, repo: s.repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, require_runtime_coverage: true });
  assert.equal(resumed.run_id, run.run_id);
});

test("a run created under the rule is held to it when it resumes with coverage required", async () => {
  const s = setup();
  const run = await create(s, runtimeWith(["AC-1", "T-1", "T-2"]));
  const st = read(run.state_file);
  delete st.runtime.checks["T-2"];
  write(run.state_file, st);
  const why = await refused(call("create_impl_run", { plan_path: s.plan, repo: s.repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, require_runtime_coverage: true }));
  assert.match(why, /runtime check missing for T-2/);
  assert.doesNotMatch(why, /T-1/);
});

test("a task already done or closed is not asked for a claim on resume", async () => {
  const s = setup();
  const run = await create(s, runtimeWith(["AC-1", "T-1", "T-2"]));
  const st = read(run.state_file);
  st.tasks.find((t) => t.id === "T-1").status = "done";
  st.tasks.find((t) => t.id === "T-2").status = "skipped";
  delete st.runtime.checks["T-1"];
  delete st.runtime.checks["T-2"];
  write(run.state_file, st);
  const resumed = await call("create_impl_run", { plan_path: s.plan, repo: s.repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, require_runtime_coverage: true });
  assert.equal(resumed.run_id, run.run_id);
});
