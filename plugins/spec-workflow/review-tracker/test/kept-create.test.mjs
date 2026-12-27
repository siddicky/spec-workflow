// Creation behaviours kept from the former suite: coverage, the one-use preflight pass, resume, the claim on the repo.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { builds, planOf, read, refusal, write } from "./helpers/kept.mjs";
import { installRecipe, makeRepo, passingPreflight, recipeFor, runtimeFor } from "./helpers/realign.mjs";

const env = setupTestEnv("rt-kept-create-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const B = builds(env, tools);
const indexed = () => (fs.existsSync(path.join(env.stateDir, "runs-index.json")) ? Object.keys(read(path.join(env.stateDir, "runs-index.json"))).length : 0);

test("a refused creation names what is missing and leaves no run, no index entry and no build directory", async () => {
  const repo = makeRepo(env.root, "refused", { stateDir: env.stateDir });
  const plan = path.join(env.root, "refused.plan.md");
  const create = (steps, args) => {
    write(plan, planOf(steps));
    const call = { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, ...args };
    return refusal(() => tools.create_impl_run.run(call));
  };
  const reasons = (...ids) => ({ runtime: runtimeFor([]), unprovable: Object.fromEntries(ids.map((c) => [c, "host only"])) });
  const before = indexed();
  assert.match(await create([{}, {}], {}), /runtime/);
  assert.match(await create([{}, {}], reasons("AC-1")), /AC-2/);
  assert.match(await create([{}], reasons("AC-1", "AC-7")), /AC-7/);
  assert.match(await create([{}], { runtime: runtimeFor([]), unprovable: { "AC-1": " " } }), /AC-1/);
  assert.match(await create([{ depends: "step 9" }], reasons("AC-1")), /not found in Steps/);
  assert.match(await create([{ depends: "step 2" }, { depends: "step 1" }], reasons("AC-1", "AC-2")), /cycl/i);
  assert.match(await create([{}], reasons("AC-1")), /preflight/i);
  assert.equal(indexed(), before);
  assert.equal(fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json")), false);
});

test("a preflight pass covers one creation with the same recipe: a re-approved change needs a new one", async () => {
  const repo = makeRepo(env.root, "pass", { stateDir: env.stateDir });
  const plan = path.join(env.root, "pass.plan.md");
  write(plan, planOf([{}]));
  const call = { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor([]), unprovable: { "AC-1": "host only" } };
  await passingPreflight(tools, env.root, call);
  installRecipe(repo, env.stateDir, { recipe: recipeFor({ setup_cmds: ["true"] }) });
  assert.match(await refusal(() => tools.create_impl_run.run(call)), /preflight/i);
  await passingPreflight(tools, env.root, call);
  const run = await tools.create_impl_run.run(call);
  await tools.close_impl_run.run({ run_id: run.run_id, outcome: "aborted", reason: "fixture" });
  assert.match(await refusal(() => tools.create_impl_run.run(call)), /preflight/i, "the pass was used up");
});

test("creating again resumes the open build with its own settings; another plan on the held repo is refused", async () => {
  const b = await B.build({ steps: [{}, {}], params: { max_lanes: 2, hold_policy: "always_back", plan_adherence: true } });
  await b.route("T-1");
  const call = { plan_path: b.planFile, repo: b.repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor([]), unprovable: { "AC-1": "x", "AC-2": "x" } };
  const again = await tools.create_impl_run.run({ ...call, hold_policy: "ask" });
  assert.equal(again.run_id, b.id);
  const s = b.state();
  assert.deepEqual([s.hold_policy, s.plan_adherence, s.wave], ["always_back", true, 1]);
  const other = path.join(b.dir, "other.plan.md");
  write(other, planOf([{}]));
  assert.match(await refusal(() => tools.create_impl_run.run({ ...call, plan_path: other, unprovable: { "AC-1": "x" } }), b.bytes), /open|already|resume/i);
  await b.call("close_impl_run", { outcome: "aborted", reason: "fixture" });
});
