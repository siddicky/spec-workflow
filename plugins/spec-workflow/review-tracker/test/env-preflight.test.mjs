// The environment preflight and the secret files of a new-rules build (PD-4, PD-7, PD-10): `preflight_impl_run` checks the
// approved recipe end to end in a temporary detached worktree and one deployment, writes the pass record `create_impl_run`
// needs, and the lane and merge runners put the secret files into their worktrees before any setup command runs.
// In-process, with the fake docker (test/fixtures/fake-docker/docker) behind a small spy that records the Compose model each
// `config` was given and the files of each snapshot an `up` found. Every directory is under os.tmpdir() (tmpRoot).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { PassThrough } from "node:stream";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, write, read, git, makeRepo, makeWorkspace, writePlan, claimsOf, runtimeFor, execRules, createNewRulesBuild,
  refused, installFakeDocker, drivers,
} from "./helpers/realign.mjs";
import { loadRecipe, approvedRecipe, readPassRecord, recordApproval, RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { approveEnvironment } from "../bin/approve-environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-env-preflight-");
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
const dock = installFakeDocker(root, {});
const D = drivers(tools);

// ---- a spy in front of the fake docker: the Compose model each `config` was given, the files each `up` found in its project directory

const spyDir = path.join(root, "spy-bin");
fs.mkdirSync(spyDir, { recursive: true });
write(path.join(spyDir, "target.txt"), path.join(dock.dir, "docker"));
write(path.join(spyDir, "docker"), `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const here = path.dirname(fs.realpathSync(process.argv[1]));
const args = process.argv.slice(2);
const rest = args[0] === "--context" ? args.slice(2) : args;
const flags = {};
let i = 1;
const withValue = new Set(["--project-directory", "--env-file", "-p", "-f"]);
while (i < rest.length && rest[i].startsWith("-")) { if (withValue.has(rest[i])) flags[rest[i]] = rest[i + 1]; i += withValue.has(rest[i]) ? 2 : 1; }
const sub = rest[0] === "compose" ? rest[i] : null;
const walk = (dir, base = "") => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name), path.join(base, e.name)) : [path.join(base, e.name)]);
if (sub === "config") {
  const n = fs.readdirSync(here).filter((f) => f.startsWith("model-")).length;
  fs.copyFileSync(flags["-f"], path.join(here, "model-" + String(n).padStart(3, "0") + ".json"));
}
if (sub === "up") {
  fs.appendFileSync(path.join(here, "ups.jsonl"), JSON.stringify({ project_directory: flags["--project-directory"], files: walk(flags["--project-directory"]).sort() }) + "\\n");
}
const ran = cp.spawnSync(fs.readFileSync(path.join(here, "target.txt"), "utf8").trim(), args, { stdio: "inherit" });
process.exit(ran.status ?? 1);
`);
fs.chmodSync(path.join(spyDir, "docker"), 0o755);
process.env.PATH = `${spyDir}${path.delimiter}${process.env.PATH}`;
const ups = () => (fs.existsSync(path.join(spyDir, "ups.jsonl")) ? fs.readFileSync(path.join(spyDir, "ups.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const models = () => fs.readdirSync(spyDir).filter((f) => f.startsWith("model-")).sort().map((f) => read(path.join(spyDir, f)));
const subs = (name) => dock.calls().filter((c) => c.sub === name).length;

// ---- fixtures

const q = (p) => `'${p}'`;
const claimsFor = (opts) => claimsOf(opts);
const callFor = (repo, plan, opts = { steps: 3 }, extra = {}) => ({
  plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(claimsFor(opts)), ...extra,
});
const recDir = (name) => { const d = path.join(root, `rec-${name}`); fs.mkdirSync(d, { recursive: true }); return d; };
const IGNORED_ENV = { ".gitignore": ".env\n" };
const SECRET = `TOP-SECRET-${crypto.randomBytes(8).toString("hex")}`;
const recipePathOf = (repo) => path.join(repo, RECIPE_DIR, RECIPE_FILE);
const passOf = (repo) => readPassRecord(stateDir, repo);

// every file of a checkout but its git directory, with size and mtime, and what git says about it (ignored files too)
function treeOf(repo) {
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else { const st = fs.statSync(full); out[path.relative(repo, full)] = `${st.size}:${st.mtimeMs}`; }
    }
  };
  walk(repo);
  return { files: out, status: git(repo, "status", "--porcelain", "--ignored"), worktrees: git(repo, "worktree", "list", "--porcelain"), branches: git(repo, "branch", "--list") };
}

// every file under a directory (that is not one of `skip`) whose bytes contain the text
function filesContaining(dir, text, skip = []) {
  const found = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (skip.includes(e.name)) continue;
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && fs.readFileSync(full).includes(text)) found.push(full);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return found;
}

const itemsOf = (result, kind) => result.environment.filter((e) => e.kind === kind);
const failedOf = (result) => result.environment.filter((e) => !e.ok);

test("P-7.1 a preflight of an approved recipe in order returns ready with every item ok and writes the pass record; setup and the tool ran in a temporary worktree at the base commit, the checkout is untouched, and nothing is left behind", async () => {
  const rec = recDir("p71");
  const repo = makeRepo(root, "p71", {
    stateDir,
    files: { ...IGNORED_ENV, ".env": SECRET },
    recipeOverrides: {
      secret_files: [".env"],
      setup_cmds: [`pwd -P > ${q(rec)}/setup-cwd && git rev-parse HEAD > ${q(rec)}/setup-head && echo built > setup-output.txt`],
      tools: [{ name: "reader", argv: ["/bin/sh", "-c", `pwd -P > ${q(rec)}/tool-cwd && cat setup-output.txt > ${q(rec)}/tool-read`] }],
    },
  });
  const plan = writePlan(root, "p71");
  const before = treeOf(repo);
  const upsBefore = subs("up");
  const downsBefore = subs("down");
  const result = await tools.preflight_impl_run.run(callFor(repo, plan));
  assert.equal(result.ready, true, JSON.stringify(result));
  assert.ok(result.environment.length >= 4, JSON.stringify(result.environment));
  assert.ok(result.environment.every((e) => e.ok === true && typeof e.kind === "string" && typeof e.item === "string" && typeof e.detail === "string"), JSON.stringify(result.environment));
  for (const kind of ["secret_file", "setup_cmd", "tool", "deployment", "service"]) assert.ok(itemsOf(result, kind).length, `an item of kind ${kind}`);
  assert.deepEqual(itemsOf(result, "service").map((e) => [e.item, e.ok]), [["web", true]]);
  assert.deepEqual(itemsOf(result, "tool").map((e) => [e.item, e.ok]), [["reader", true]]);
  assert.equal(itemsOf(result, "setup_cmd").length, 1);
  assert.equal(itemsOf(result, "setup_cmd")[0].ok, true);
  assert.deepEqual(itemsOf(result, "deployment").map((e) => [e.item, e.ok]), [["start", true], ["stop", true]]);
  // the secret file: one successful row, its path only, no content
  assert.deepEqual(itemsOf(result, "secret_file").map((e) => [e.item, e.ok]), [[".env", true]]);
  assert.equal(JSON.stringify(result).includes(SECRET), false, "no secret content in the result");
  // the deployment is an ordinary tracked one, stopped
  assert.ok(result.deployment?.run_id && result.deployment?.deployment_id, JSON.stringify(result));
  const tracked = await tools.get_deployment_status.run({ run_id: result.deployment.run_id, deployment_id: result.deployment.deployment_id });
  assert.equal(tracked.status, "stopped");

  // the pass record: this recipe, this base commit, this path_env, this set of repos
  const pass = passOf(repo);
  assert.equal(pass.recipe_sha256, loadRecipe(repo).sha256);
  assert.equal(pass.base_commit, git(repo, "rev-parse", "HEAD"));
  assert.equal(pass.path_env, process.env.PATH);
  assert.deepEqual(pass.repos, [repo]);

  // the commands' own records: one temporary worktree, at the base commit, and the tool read what setup wrote there
  const setupCwd = read_text(path.join(rec, "setup-cwd"));
  assert.equal(read_text(path.join(rec, "tool-cwd")), setupCwd);
  assert.equal(read_text(path.join(rec, "setup-head")), git(repo, "rev-parse", "HEAD"));
  assert.equal(read_text(path.join(rec, "tool-read")), "built");
  assert.notEqual(setupCwd, repo);
  assert.ok(setupCwd.startsWith(fs.realpathSync(os.tmpdir())), `${setupCwd} is under the temporary directory`);
  assert.equal(fs.existsSync(setupCwd), false, "the temporary worktree is removed");
  // the checkout has no new or changed file, no worktree or branch was left, and the deployment was stopped
  assert.deepEqual(treeOf(repo), before);
  assert.equal(fs.existsSync(path.join(repo, "setup-output.txt")), false);
  assert.equal(subs("up") - upsBefore, 1);
  assert.equal(subs("down") - downsBefore, 1);
});

test("P-7.2 a failing setup command, a tool that exits non-zero and a secret file missing from the checkout are all in the one list with ok false, ready is false, and create_impl_run with the same arguments is refused", async () => {
  const repo = makeRepo(root, "p72", {
    stateDir,
    files: IGNORED_ENV,
    recipeOverrides: {
      setup_cmds: ["exit 3"],
      tools: [{ name: "lint", argv: ["/bin/sh", "-c", "exit 1"] }],
      secret_files: [".env"],
    },
  });
  const plan = writePlan(root, "p72");
  const call = callFor(repo, plan);
  const result = await tools.preflight_impl_run.run(call);
  assert.equal(result.ready, false);
  const failed = failedOf(result);
  assert.deepEqual(failed.map((e) => [e.kind, e.item]).sort(), [["secret_file", ".env"], ["setup_cmd", "exit 3"], ["tool", "lint"]]);
  // it did not stop at the first failure: the deployment was still checked
  assert.ok(itemsOf(result, "service").length > 0, `the deployment's services were listed: ${JSON.stringify(result.environment)}`);
  assert.ok(itemsOf(result, "service").every((e) => e.ok), JSON.stringify(result.environment));
  assert.equal(passOf(repo), null);
  assert.match(await refused(tools.create_impl_run.run(call)), /run preflight_impl_run/);
  assert.equal(fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json")), false);
});

test("P-7.3 a listed service that does not come up is reported ok false and the deployment is stopped; a workspace request starts one deployment holding both repos' services and reports the second repo's unhealthy service", async () => {
  const both = { services: { web: { build: { context: "." } }, api: { build: { context: "." } } } };
  const repo = makeRepo(root, "p73", { stateDir, recipeOverrides: { compose: both, services: ["web", "api"] } });
  const plan = writePlan(root, "p73");
  const call = callFor(repo, plan);
  dock.setControl({
    model: both,
    ps: [{ ID: "c-web", Service: "web", State: "running", Health: "healthy" }, { ID: "c-api", Service: "api", State: "exited" }],
  });
  const upsBefore = subs("up");
  const downsBefore = subs("down");
  const result = await tools.preflight_impl_run.run(call);
  assert.equal(result.ready, false);
  assert.deepEqual(failedOf(result).map((e) => [e.kind, e.item]), [["service", "api"]]);
  assert.equal(result.environment.find((e) => e.item === "web").ok, true);
  assert.equal(subs("up") - upsBefore, 1);
  assert.equal(subs("down") - downsBefore, 1, "the deployment is stopped");
  assert.equal(passOf(repo), null);
  assert.match(await refused(tools.create_impl_run.run(call)), /run preflight_impl_run/);

  // a workspace of two repos: one `up` for the request; only the second repo's service is unhealthy after it
  const { ws, repos } = makeWorkspace(root, "ws-p73", ["alpha", "beta"], { stateDir });
  const wsPlan = writePlan(root, "p73-ws", { repos: ["alpha", "beta"], steps: 2 });
  const wsCall = { plan_path: wsPlan, workspace: ws, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(claimsFor({ steps: 2 })) };
  const model = { services: { "web-alpha": { build: { context: "." } }, "web-beta": { build: { context: "." } } } };
  dock.setControl({
    model,
    ps: [{ ID: "c-a", Service: "web-alpha", State: "running", Health: "healthy" }, { ID: "c-b", Service: "web-beta", State: "running", Health: "unhealthy" }],
  });
  const upsAt = subs("up");
  const modelsAt = models().length;
  const wsResult = await tools.preflight_impl_run.run(wsCall);
  assert.equal(wsResult.ready, false, JSON.stringify(wsResult));
  assert.equal(subs("up") - upsAt, 1, "one deployment for the request, not one per repo");
  assert.equal(models().length - modelsAt, 1);
  assert.deepEqual(Object.keys(models().at(-1).services).sort(), ["web-alpha", "web-beta"], "the model given to Docker holds both repos' services");
  assert.deepEqual(failedOf(wsResult).map((e) => [e.kind, e.item, e.repo]), [["service", "web-beta", "beta"]]);
  assert.equal(wsResult.environment.find((e) => e.item === "web-alpha").ok, true);
  assert.equal(passOf(repos.alpha), null);
  assert.equal(passOf(repos.beta), null);
  assert.match(await refused(tools.create_impl_run.run(wsCall)), /run preflight_impl_run/);
  dock.setControl({});
});

test("P-7.4 a secret file is copied with the same bytes into the preflight worktree and appears in no result, record or state file nor in a snapshot; a lane that stops git ignoring it still leaves it out of the snapshots of the lane worktree and of the merge worktree", async () => {
  // the preflight
  const rec = recDir("p74");
  const repo = makeRepo(root, "p74", {
    stateDir,
    files: { ...IGNORED_ENV, ".env": SECRET },
    recipeOverrides: { secret_files: ["./.env"], tools: [{ name: "reads-secret", argv: ["/bin/sh", "-c", `cat .env > ${q(rec)}/tool-env`] }] },
  });
  // the checkout ignores .env (its .gitignore stays on disk, untracked) but the base commit has no .gitignore, so the
  // preflight worktree holds .env as an untracked file and only the snapshot's explicit exclusion keeps it out of the deployment
  git(repo, "rm", "-q", "--cached", ".gitignore");
  git(repo, "commit", "-qm", "base stops tracking .gitignore");
  assert.equal(git(repo, "ls-tree", "-r", "--name-only", "HEAD").split("\n").includes(".gitignore"), false);
  assert.equal(git(repo, "check-ignore", ".env"), ".env", "the checkout ignores the file");
  assert.deepEqual(loadRecipe(repo).secret_files, [".env"], "one canonical form for the path as written");
  const plan = writePlan(root, "p74");
  const upsBefore = ups().length;
  const result = await tools.preflight_impl_run.run(callFor(repo, plan));
  assert.equal(result.ready, true, JSON.stringify(result));
  assert.equal(fs.readFileSync(path.join(rec, "tool-env"), "utf8"), SECRET, "the tool read the checkout's bytes in the worktree");
  assert.equal(JSON.stringify(result).includes(SECRET), false, "the result");
  assert.equal(JSON.stringify(passOf(repo)).includes(SECRET), false, "the pass record");
  assert.deepEqual(filesContaining(stateDir, SECRET), [], "no state file");
  const seen = ups().slice(upsBefore);
  assert.equal(seen.length, 1);
  assert.ok(seen[0].files.length > 0 && !seen[0].files.includes(".env"), `the deployment snapshot: ${seen[0].files}`);

  // a build whose lane stops git ignoring the file (it empties .gitignore)
  const repo2 = makeRepo(root, "p74b", {
    stateDir,
    files: { ...IGNORED_ENV, ".env": SECRET },
    recipeOverrides: { secret_files: [".env"] },
  });
  const opts = { steps: 1 };
  dock.setControl({ exec: execRules(claimsOf(opts)) });
  const run = await createNewRulesBuild(tools, root, { name: "p74b", repo: repo2, plan_opts: opts });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const upsAt = ups().length;
  const { lane, rec: recorded } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt && test -f .env && : > .gitignore");
  assert.equal(recorded.lane_status, "attesting");
  const laneTree = read(run.state_file).lanes[0].worktree;
  assert.equal(fs.readFileSync(path.join(laneTree, ".env"), "utf8"), SECRET, "the lane worktree has the file");
  assert.match(git(laneTree, "status", "--porcelain"), /^\?\? \.env$/m, "git no longer ignores it in the lane worktree");
  assert.equal(git(repo2, "ls-tree", "-r", "--name-only", read(run.state_file).lanes[0].branch).split("\n").includes(".env"), false, "the lane's commit does not hold it");
  const started = await D.call("start_deployment", { run_id: run.run_id, lane_id: lane.lane_id });
  await D.call("stop_deployment", { run_id: run.run_id, deployment_id: started.deployment_id });
  await D.attest(run, lane.lane_id, "T-1");
  await D.merge(run);
  const mergeTree = path.join(repo2, ".spec-ralph", "worktrees", "_merge");
  assert.equal(fs.readFileSync(path.join(mergeTree, ".env"), "utf8"), SECRET, "the merge worktree has the file");
  assert.match(git(mergeTree, "status", "--porcelain"), /^\?\? \.env$/m, "git no longer ignores it in the merge worktree");
  const mergeStarted = await D.call("start_deployment", { run_id: run.run_id });
  await D.call("stop_deployment", { run_id: run.run_id, deployment_id: mergeStarted.deployment_id });
  const snapshots = ups().slice(upsAt);
  assert.ok(snapshots.length >= 4, `lane and merge snapshots were taken (${snapshots.length})`);
  for (const s of snapshots) assert.ok(s.files.length > 0 && !s.files.includes(".env"), `a snapshot holds the secret file: ${s.files}`);
  // no secret content in state, a result or a receipt (the worktrees themselves are not state)
  assert.deepEqual(filesContaining(stateDir, SECRET), []);
  assert.deepEqual(filesContaining(path.join(repo2, ".spec-ralph"), SECRET, ["worktrees"]), []);
  await D.call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  dock.setControl({});
});

test("P-7.5 after a passing preflight, create_impl_run is refused when the recipe was re-approved with different content, the base commit moved, the path_env differs, or the set of repos differs, and says to run the preflight again", async () => {
  const noOther = (message) => {
    assert.match(message, /no preflight pass matches/);
    assert.match(message, /run preflight_impl_run/);
    assert.doesNotMatch(message, /runtime check missing|not approved|is not the tip/);
  };
  const repo = makeRepo(root, "p75", { stateDir });
  const plan = writePlan(root, "p75");
  const call = callFor(repo, plan);
  const pass = async (c = call) => { const r = await tools.preflight_impl_run.run(c); assert.equal(r.ready, true, JSON.stringify(r)); };

  await pass();
  const original = fs.readFileSync(recipePathOf(repo), "utf8");
  write(recipePathOf(repo), { ...JSON.parse(original), setup_cmds: ["true"] });
  recordApproval(stateDir, repo);
  noOther(await refused(tools.create_impl_run.run(call)));

  await pass();
  git(repo, "commit", "--allow-empty", "-qm", "the base moved");
  noOther(await refused(tools.create_impl_run.run(call)));

  await pass();
  noOther(await refused(tools.create_impl_run.run({ ...call, path_env: `${process.env.PATH}${path.delimiter}${path.join(root, "elsewhere")}` })));

  // a workspace: the preflight checked alpha and beta together; a call that names alpha alone is a different set
  const { ws, repos } = makeWorkspace(root, "ws-p75", ["alpha", "beta"], { stateDir });
  const planAB = writePlan(root, "p75-ab", { repos: ["alpha", "beta"], steps: 2 });
  const planA = writePlan(root, "p75-a", { repos: ["alpha"], steps: 1 });
  const base = { workspace: ws, path_env: process.env.PATH, qa_mcp_servers: { playwright: null } };
  dock.setControl({ model: { services: { web: { build: { context: "." } }, "web-alpha": { build: { context: "." } }, "web-beta": { build: { context: "." } } } } });
  const callAB = { ...base, plan_path: planAB, runtime: runtimeFor(claimsFor({ steps: 2 })) };
  const callA = { ...base, plan_path: planA, runtime: runtimeFor(claimsFor({ steps: 1 })) };
  await pass(callAB);
  noOther(await refused(tools.create_impl_run.run(callA)));

  // each refusal was for the mismatch alone: with a preflight that matches, the same calls are created
  await pass();
  assert.equal((await tools.create_impl_run.run(call)).resumed, false);
  await pass(callA);
  assert.equal((await tools.create_impl_run.run(callA)).resumed, false);
  assert.ok(repos.alpha);
  dock.setControl({});
});

test("P-7.6 a preflight that fails, is refused early, or follows a creation leaves no pass record, and create_impl_run is refused until a preflight passes again", async () => {
  const flag = path.join(recDir("p76"), "fail");
  const repo = makeRepo(root, "p76", { stateDir, recipeOverrides: { tools: [{ name: "gate", argv: ["/bin/sh", "-c", `test ! -f ${q(flag)}`] }] } });
  const plan = writePlan(root, "p76");
  const call = callFor(repo, plan);
  const pass = async (c = call) => assert.equal((await tools.preflight_impl_run.run(c)).ready, true);
  const needsPreflight = async (c = call) => assert.match(await refused(tools.create_impl_run.run(c)), /no preflight pass matches/);

  // a tool that now fails
  await pass();
  assert.ok(passOf(repo));
  fs.writeFileSync(flag, "x");
  const failed = await tools.preflight_impl_run.run(call);
  assert.equal(failed.ready, false);
  assert.deepEqual(failedOf(failed).map((e) => e.item), ["gate"]);
  assert.equal(passOf(repo), null);
  await needsPreflight();
  fs.rmSync(flag);

  // one pass, one build: a second plan on the same recipe and base needs its own pass
  await pass();
  const first = await tools.create_impl_run.run(call);
  assert.equal(first.resumed, false);
  assert.equal(passOf(repo), null, "a successful creation deletes the record");
  await D.call("close_impl_run", { run_id: first.run_id, outcome: "aborted" });
  const plan2 = writePlan(root, "p76-second");
  const call2 = callFor(repo, plan2);
  await needsPreflight(call2);
  await pass(call2);
  assert.equal((await tools.create_impl_run.run(call2)).resumed, false);
  await D.call("close_impl_run", { run_id: read(path.join(repo, ".spec-ralph", "tracker.json")).run_id, outcome: "aborted" });

  // a preflight refused early because the plan has a build problem
  const plan3 = writePlan(root, "p76-third");
  const call3 = callFor(repo, plan3);
  await pass(call3);
  const problem = await tools.preflight_impl_run.run({ ...call3, runtime: runtimeFor(["AC-1"]) });
  assert.equal(problem.ready, false);
  assert.match(problem.problems.join("\n"), /runtime check missing for AC-2/);
  assert.equal(passOf(repo), null);
  await needsPreflight(call3);

  // a preflight refused early because the recipe is no longer approved; the bytes are put back, the approval holds again
  await pass(call3);
  const bytes = fs.readFileSync(recipePathOf(repo), "utf8");
  fs.writeFileSync(recipePathOf(repo), `${bytes}\n`);
  const unapproved = await tools.preflight_impl_run.run(call3);
  assert.equal(unapproved.ready, false);
  assert.match(unapproved.problems.join("\n"), /changed since it was approved/);
  assert.equal(passOf(repo), null);
  fs.writeFileSync(recipePathOf(repo), bytes);
  await needsPreflight(call3);
});

test("P-7.7 after one byte of an approved recipe changes, the preflight is refused with the unapproved reason before any setup command or Docker command runs; after the approval command is run again it passes", async () => {
  const marker = path.join(recDir("p77"), "setup-ran");
  const repo = makeRepo(root, "p77", { stateDir, recipeOverrides: { setup_cmds: [`touch ${q(marker)}`] } });
  const plan = writePlan(root, "p77");
  const call = callFor(repo, plan);
  fs.appendFileSync(recipePathOf(repo), " ");
  const callsBefore = dock.calls().length;
  const refusedRun = await tools.preflight_impl_run.run(call);
  assert.equal(refusedRun.ready, false);
  assert.equal(refusedRun.environment, undefined, "nothing was checked");
  assert.match(refusedRun.problems.join("\n"), /changed since it was approved/);
  assert.equal(fs.existsSync(marker), false, "no setup command ran");
  assert.equal(dock.calls().length, callsBefore, "no Docker command ran");
  assert.equal(passOf(repo), null);

  // the operator approves it again with the approval command, at a terminal
  const stdin = new PassThrough();
  stdin.isTTY = true;
  const sink = { write: () => true };
  const done = approveEnvironment({ argv: [repo], stdin, stdout: sink, stderr: sink, env: { REVIEW_TRACKER_STATE_DIR: stateDir } });
  stdin.write(`${loadRecipe(repo).sha256.slice(0, 8)}\n`);
  stdin.end();
  assert.equal(await done, 0);
  const passed = await tools.preflight_impl_run.run(call);
  assert.equal(passed.ready, true, JSON.stringify(passed));
  assert.equal(fs.existsSync(marker), true);
});

test("P-7.8 a first setup command that reads a secret file and fails without it succeeds in the lane worktree and in the merge worktree, which both held the checkout's bytes when setup started", async () => {
  const log = path.join(recDir("p78"), "setup-log");
  const repo = makeRepo(root, "p78", {
    stateDir,
    files: { ...IGNORED_ENV, ".env": SECRET },
    recipeOverrides: {
      secret_files: [".env"],
      setup_cmds: [`cat .env > /dev/null && printf '%s|%s\\n' "$(pwd -P)" "$(cat .env)" >> ${q(log)}`],
    },
  });
  const opts = { steps: 1 };
  dock.setControl({ exec: execRules(claimsOf(opts)) });
  const run = await createNewRulesBuild(tools, root, { name: "p78", repo, plan_opts: opts });
  const afterPreflight = fs.readFileSync(log, "utf8").split("\n").filter(Boolean).length;
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane, rec } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  assert.equal(rec.lane_status, "attesting", "the lane's setup succeeded");
  await D.attest(run, lane.lane_id, "T-1");
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true);
  const lines = fs.readFileSync(log, "utf8").split("\n").filter(Boolean).slice(afterPreflight).map((l) => l.split("|"));
  assert.ok(lines.length >= 2, `lane and merge setup ran (${lines.length})`);
  assert.ok(lines.every(([, content]) => content === SECRET), "the file held the checkout's bytes when setup started");
  assert.ok(lines.some(([cwd]) => cwd.endsWith(path.join("worktrees", "L-1"))), "the lane worktree");
  assert.ok(lines.some(([cwd]) => cwd.endsWith(path.join("worktrees", "_merge"))), "the merge worktree");
  await D.call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  dock.setControl({});
});

test("a secret file written as ./.env, a/../.env or .env/ is one canonical path in every consumer: the recipe loaders return it once, and the preflight copies it once", async () => {
  const repo = makeRepo(root, "ki13", { stateDir, files: { ...IGNORED_ENV, ".env": SECRET }, recipeOverrides: { secret_files: ["./.env", "a/../.env", ".env/"] } });
  assert.deepEqual(loadRecipe(repo).secret_files, [".env"]);
  assert.deepEqual(loadRecipe(repo).recipe.secret_files, [".env"]);
  assert.deepEqual(approvedRecipe(stateDir, repo).secret_files, [".env"]);
  const result = await tools.preflight_impl_run.run(callFor(repo, writePlan(root, "ki13")));
  assert.equal(result.ready, true, JSON.stringify(result));
  assert.deepEqual(itemsOf(result, "secret_file").map((e) => [e.item, e.ok]), [[".env", true]]);
});

test("a recipe with no base_branch is invalid: the loader names it, the approval command refuses it and no approval is recorded", async () => {
  const repo = makeRepo(root, "ki18", { stateDir, recipe: "none" });
  const { base_branch, ...without } = JSON.parse(JSON.stringify({ version: 1, base_branch: "main", compose: { services: { web: { build: { context: "." } } } }, services: ["web"] }));
  assert.equal(base_branch, "main");
  write(recipePathOf(repo), without);
  assert.match(loadRecipe(repo).problems.join("\n"), /base_branch/);
  assert.equal(approvedRecipe(stateDir, repo).approved, false);
  assert.throws(() => recordApproval(stateDir, repo), /base_branch/);
  const stdin = new PassThrough();
  stdin.isTTY = true;
  const errs = [];
  const done = approveEnvironment({ argv: [repo], stdin, stdout: { write: () => true }, stderr: { write: (t) => { errs.push(String(t)); return true; } }, env: { REVIEW_TRACKER_STATE_DIR: stateDir } });
  stdin.write(`${loadRecipe(repo).sha256.slice(0, 8)}\n`);
  stdin.end();
  assert.equal(await done, 1);
  assert.match(errs.join(""), /base_branch/);
  assert.equal(fs.existsSync(path.join(stateDir, "environments")) && fs.readdirSync(path.join(stateDir, "environments")).some((f) => read(path.join(stateDir, "environments", f)).repo === repo), false);
});

function read_text(file) {
  return fs.readFileSync(file, "utf8").trim();
}

test("preflight blocks missing doc and version prerequisites without running the acceptance claims", async () => {
  const repo = makeRepo(root, "claim-prerequisites", { stateDir });
  const plan = writePlan(root, "claim-prerequisites", { steps: 1 });
  const args = callFor(repo, plan, { steps: 1 });
  args.runtime.checks["AC-1"].prerequisites = {
    files: [".claude/rules/media-library.md"],
    executables: [{ name: "/usr/local/bin/ffmpeg", version: "4.4.1", version_arg: "-version" }],
  };
  // An old procedure note can coexist with an automatic check.
  args.runtime.manual_checks = { "AC-1": "Check the deployment logs if the automatic probe fails." };
  args.preflight_verification = false;
  args.preflight_bypass_reason = "The fixture tests runtime prerequisites independently of Verification probes.";
  dock.setControl({ exec: [{ when: "command -v", status: 0 }] });
  try {
    const result = await tools.preflight_impl_run.run(args);
    assert.equal(result.ready, false, JSON.stringify(result));
    const gaps = failedOf(result).filter((row) => row.kind === "claim-prerequisite");
    assert.equal(gaps.length, 2, JSON.stringify(result));
    assert.match(gaps[0].item, /\.claude\/rules\/media-library\.md/);
    assert.match(gaps[1].item, /ffmpeg 4\.4\.1/);
    assert.deepEqual(gaps.map(({ claims }) => claims), [["AC-1"], ["AC-1"]]);
    assert.ok(dock.calls().some((call) => call.argv?.includes("/usr/local/bin/ffmpeg") && call.argv.at(-1) === "-version"));
    assert.ok(result.timings.prerequisites_ms >= 0);
    assert.equal(fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json")), false);

    dock.setControl({ exec: ["command -v", "test -f", "grep -Eq"].map((when) => ({ when, status: 0 })) });
    assert.equal((await tools.preflight_impl_run.run(args)).ready, true);
    assert.ok(passOf(repo)?.verification_digest, "the pass binds prerequisites even when Verification probes are bypassed");
    args.runtime.checks["AC-1"].prerequisites.files.push(".claude/rules/extra.md");
    await assert.rejects(() => tools.create_impl_run.run(args), /no preflight pass matches/);
  } finally { dock.setControl({}); }
});

test("version prerequisite accepts common prefixes and package suffixes while keeping version boundaries", async () => {
  const repo = makeRepo(root, "version-prerequisite", { stateDir });
  const plan = writePlan(root, "version-prerequisite", { steps: 1 });
  const args = callFor(repo, plan, { steps: 1 });
  args.runtime.checks["AC-1"].prerequisites = { executables: [{ name: "node", version: "20.11.1" }] };
  dock.setControl({ exec: [{ when: "command -v", status: 0 }, { when: "grep -Eq", status: 0 }] });
  try {
    assert.equal((await tools.preflight_impl_run.run(args)).ready, true);
    const versionProbe = dock.calls().findLast(({ argv }) => argv?.[3] === "preflight" && argv[4] === "node" && argv.at(-1) === "--version");
    assert.ok(versionProbe);
    const fixture = path.join(recDir("version-prerequisite"), "version.sh");
    for (const [output, passes] of [
      ["v20.11.1", true],
      ["node version 20.11.1-0ubuntu0.22.04.1", true],
      ["node version 20.11.1+local", true],
      ["v20.11.10", false],
      ["1.20.11.1", false],
      ["20.11.1.0", false],
      ["unrelated20.11.1", false],
    ]) {
      write(fixture, `#!/bin/sh\nprintf '%s\\n' '${output}'\n`);
      fs.chmodSync(fixture, 0o755);
      const [shell, flag, script, arg0, , ...probeArgs] = versionProbe.argv;
      const probe = spawnSync(shell, [flag, script, arg0, fixture, ...probeArgs], { encoding: "utf8" });
      assert.equal(probe.status === 0, passes, `version output: ${output}`);
    }
  } finally { dock.setControl({}); }
});

test("implementation status asks for manual runtime claims before recording the lane and merge", async () => {
  const repo = makeRepo(root, "manual-claim-order", { stateDir });
  const procedure = { phase: "each_merge", service: "web", argv: ["echo", "AC-1: ok"], expected: "AC-1: ok", observation: "AC-1 holds" };
  const run = await createNewRulesBuild(tools, root, {
    name: "manual-claim-order", repo, plan_opts: { steps: 1 },
    runtime: { checks: {}, manual_checks: { "AC-1": procedure } },
  });
  await tools.route_wave.run({ run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const lane = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
  const done = spawnSync("/bin/sh", ["-c", lane.command], {
    encoding: "utf8", env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: "mkdir -p src && echo 1 > src/f1.txt" },
  });
  assert.equal(done.status, 0, done.stderr);
  const status = await tools.impl_status.run({ run_id: run.run_id });
  const action = status.next_actions.find(({ tool }) => tool === "record_lane_iteration");
  assert.equal(action.mechanical, false);
  assert.deepEqual(action.runtime_evidence[0].deployment.args, { run_id: run.run_id, lane_id: lane.lane_id });
  const { phase, ...definition } = procedure;
  assert.deepEqual(action.runtime_evidence[0].before.args, { ...definition, run_id: run.run_id, claim: "AC-1", verdict: "verified" });

  const prove = async ({ deployment, before }) => {
    const deployed = await tools.start_deployment.run(deployment.args);
    const args = { ...before.args, deployment_id: deployed.deployment_id };
    try {
      const evidence = await tools.run_claim_check.run(args);
      assert.equal(evidence.outcome, "verified");
    } finally { await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: deployed.deployment_id }); }
  };
  dock.setControl({ exec: execRules(["AC-1"]) });
  try {
    await prove(action.runtime_evidence[0]);
    const ready = await tools.impl_status.run({ run_id: run.run_id });
    assert.equal(ready.next_actions.find(({ tool }) => tool === "record_lane_iteration").mechanical, true);
    await tools.record_lane_iteration.run(action.args);
    await D.attest(run, lane.lane_id, "T-1");
    await D.assignMerge(run);
    const merged = await tools.impl_status.run({ run_id: run.run_id });
    const record = merged.next_actions.find(({ tool }) => tool === "record_wave_merge");
    assert.equal(record.mechanical, false);
    assert.deepEqual(record.runtime_evidence[0].deployment.args, { run_id: run.run_id });
    await prove(record.runtime_evidence[0]);
    assert.equal((await tools.record_wave_merge.run(record.args)).all_checks_passed, true);
  } finally { dock.setControl({}); }
});
