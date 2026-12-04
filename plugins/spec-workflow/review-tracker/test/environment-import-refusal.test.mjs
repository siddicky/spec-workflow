// The tracker's refusals for a repo with no recipe file name the import command and /spec-environment, never the approval
// command (P-8.1, P-8.2); the refusals for a recipe that exists but is not approved keep today's text (P-8.4, P-8.5).
// In-process, with the fake docker standing in for Docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, makeRepo, writePlan, claimsOf, execRules, createNewRulesBuild, refused, installFakeDocker, drivers, runtimeFor,
} from "./helpers/realign.mjs";
import { approvedRecipe, approvalFile, RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-import-refusal-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions"),
});
const { tools } = await import("../server/review-tracker.mjs");
installFakeDocker(root, { exec: execRules(claimsOf({ steps: 3 })) });
const D = drivers(tools);

// the quoting rule of the tracker's commands
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const importCommand = (repo) => `node ${shq(path.join(TRACKER, "bin", "import-environment.mjs"))} ${shq(repo)}`;
const approveCommand = (repo) => `node ${shq(path.join(TRACKER, "bin", "approve-environment.mjs"))} ${shq(repo)}`;
const recipeFile = (repo) => path.join(repo, RECIPE_DIR, RECIPE_FILE);
const callOf = (repo, plan) => ({ plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(claimsOf({ steps: 3 })) });

// a created new-rules build with its three lanes done: a deployment may be started from it
async function build(name) {
  const repo = makeRepo(root, name, { stateDir });
  const run = await createNewRulesBuild(tools, root, { name, repo });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  return { repo, run };
}

test("P-8.1 preflight_impl_run and create_impl_run on a repo with no recipe file name the import command and /spec-environment, quoted for the shell", async () => {
  for (const name of ["p81", "it's-repo"]) {
    const repo = makeRepo(root, name, { stateDir, recipe: "none" });
    const plan = writePlan(root, `${name.replace(/\W/g, "")}-plan`);
    const detail = `no recipe at ${recipeFile(repo)}`;
    const expected = `${repo}: the environment recipe is missing (${detail}). Import one from another checkout of this repository with: ${importCommand(repo)} (it lists candidates; add --from <path>), or create one with /spec-environment ${repo}`;
    const created = await refused(tools.create_impl_run.run(callOf(repo, plan)));
    assert.equal(created, `build preflight failed:\n- ${expected}`, "create_impl_run");
    const dry = await tools.preflight_impl_run.run(callOf(repo, plan));
    assert.equal(dry.ready, false);
    assert.deepEqual(dry.problems, [expected], "preflight_impl_run");
    if (name.includes("'")) {
      // the command printed in the refusal itself splits into node, the script's absolute path and the repo path
      const m = /Import one from another checkout of this repository with: (.+) \(it lists candidates; add --from <path>\)/.exec(created);
      assert.ok(m, `no import command in: ${created}`);
      const printed = spawnSync("/bin/sh", ["-c", `printf "%s\\n" ${m[1]}`], { encoding: "utf8" });
      assert.deepEqual(printed.stdout.split("\n").slice(0, -1), ["node", path.join(TRACKER, "bin", "import-environment.mjs"), repo]);
    }
  }
});

test("P-8.2 start_deployment on a created build whose recipe file is then deleted names the import command and /spec-environment, not the approval command", async () => {
  const { repo, run } = await build("p82");
  fs.rmSync(recipeFile(repo));
  const message = await refused(D.call("start_deployment", { run_id: run.run_id }));
  assert.ok(message.includes("the environment recipe is missing"), message);
  assert.ok(message.includes(importCommand(repo)), message);
  assert.ok(message.includes(`/spec-environment ${repo}`), message);
  assert.ok(!message.includes("approve-environment.mjs"), message);
});

test("P-8.4 creation for an invalid, unapproved (no-record) and edited recipe keeps the approval-command text", async () => {
  for (const [label, recipe] of [["invalid", "approved"], ["norecord", "unapproved"], ["edited", "edited"]]) {
    const repo = makeRepo(root, `p84-${label}`, { stateDir, recipe });
    if (label === "invalid") fs.writeFileSync(recipeFile(repo), "this is not json");
    const state = approvedRecipe(stateDir, repo);
    assert.equal(state.approved, false);
    assert.equal(state.reason, { invalid: "invalid", norecord: "no-record", edited: "hash-differs" }[label]);
    const message = await refused(tools.create_impl_run.run(callOf(repo, writePlan(root, `p84-${label}`))));
    assert.equal(message, `build preflight failed:\n- ${repo}: the environment recipe is not approved (${state.detail}). The operator approves it with: ${approveCommand(repo)}`, label);
    assert.ok(!message.includes("import-environment.mjs"), label);
  }
});

test("P-8.5 start_deployment for a created build whose recipe is then invalid, unapproved or edited keeps the approval-command text", async () => {
  for (const label of ["invalid", "no-record", "hash-differs"]) {
    const { repo, run } = await build(`p85-${label}`);
    if (label === "invalid") fs.writeFileSync(recipeFile(repo), "this is not json");
    if (label === "no-record") fs.rmSync(approvalFile(stateDir, repo));
    if (label === "hash-differs") fs.appendFileSync(recipeFile(repo), " ");
    const state = approvedRecipe(stateDir, repo);
    assert.equal(state.reason, label);
    const message = await refused(D.call("start_deployment", { run_id: run.run_id }));
    assert.equal(message, `the environment recipe is not approved (${state.detail}). The operator approves it with: ${approveCommand(repo)}`, label);
    assert.ok(!message.includes("import-environment.mjs"), label);
  }
});
