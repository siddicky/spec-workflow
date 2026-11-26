// Deployments start from the approved environment recipe and nothing else, and a build's receipts are bound to it
// (P-4.1, P-4.2, P-8.1 to P-8.6). In-process, with the fake docker (test/fixtures/fake-docker/docker) standing in for Docker:
// its `config` answer comes from its control file, so what the store handed Docker is read from the `-f` file of the
// recorded `compose ... config` call. Receipts for the mismatch cases are written into the temp state directory by the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, write, read, git, makeRepo, writePlan, claimsOf, execRules, createNewRulesBuild, refused, installFakeDocker,
  receiptsOf, drivers, recipeFor, checkFor,
} from "./helpers/realign.mjs";
import { loadRecipe, recordApproval, RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-approved-deployments-");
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
const CLAIMS = claimsOf({ steps: 3 });
const dock = installFakeDocker(root, { exec: execRules([...CLAIMS, "P-1.1"]) });
const D = drivers(tools);

const ECHO = (i) => `mkdir -p src && echo ${i} > src/f${i}.txt`;
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const recipeFile = (repo) => path.join(repo, RECIPE_DIR, RECIPE_FILE);
const NOT_FROM_RECIPE = /not started from the approved recipe/;
const ONLY_SOURCE = /approved (?:environment )?recipe is the only source/;

// the model the store handed Docker's `config`: the file after `-f` of the last config call
const configFile = () => {
  const call = dock.calls().filter((c) => c.sub === "config").at(-1);
  assert.ok(call, "docker was asked for a config");
  return call.args[call.args.indexOf("-f") + 1];
};
const lastConfig = () => ({ file: configFile(), model: read(configFile()) });
const deploymentDir = (run, id) => path.join(stateDir, "orbstack", run.run_id, id);

// a build with its three lanes recorded and attested; with `finish`, its merge and gate too
async function build(name, { finish = false, repoOpts = {} } = {}) {
  dock.setControl({ exec: execRules(CLAIMS) });
  const repo = makeRepo(root, name, { stateDir, ...repoOpts });
  const run = await createNewRulesBuild(tools, root, { name, repo });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }, { task_id: "T-3" }] });
  const lanes = [];
  for (const i of [1, 2, 3]) {
    const { lane } = await D.iterate(run, `T-${i}`, ECHO(i));
    await D.attest(run, lane.lane_id, `T-${i}`);
    lanes.push(lane);
  }
  if (finish) {
    await D.merge(run);
    await D.gateReview(run);
  }
  return { repo, run, lanes };
}

// rewrite the receipts of one claim in the run's state directory
function rewriteReceipts(run, claim, change) {
  const dir = path.join(stateDir, "orbstack", run.run_id);
  const originals = new Map();
  for (const file of fs.readdirSync(dir).filter((f) => /^E-[0-9a-f]{32}\.json$/.test(f))) {
    const receipt = read(path.join(dir, file));
    if (receipt.claim !== claim) continue;
    originals.set(file, fs.readFileSync(path.join(dir, file), "utf8"));
    const next = { ...receipt };
    change(next);
    write(path.join(dir, file), next);
  }
  assert.ok(originals.size > 0, `receipts of ${claim} exist`);
  return () => { for (const [file, text] of originals) fs.writeFileSync(path.join(dir, file), text); };
}

test("P-4.1 a verified receipt whose environment_sha256 is absent or differs from the approved hash does not satisfy complete; with every receipt from the approved recipe, complete is accepted", async () => {
  const { repo, run } = await build("p41", { finish: true });
  const approved = loadRecipe(repo).sha256;
  const receipts = receiptsOf(stateDir, run.run_id);
  assert.ok(receipts.length > 0 && receipts.every((r) => r.outcome === "verified" && r.environment_sha256 === approved), "the build's own deployments carry the approved hash");

  const restoreDiffers = rewriteReceipts(run, "AC-2", (r) => { r.environment_sha256 = "0".repeat(64); });
  const differs = await refused(D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" }));
  assert.match(differs, NOT_FROM_RECIPE);
  assert.match(differs, /AC-2/);
  restoreDiffers();

  const restoreAbsent = rewriteReceipts(run, "AC-2", (r) => { delete r.environment_sha256; });
  const absent = await refused(D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" }));
  assert.match(absent, NOT_FROM_RECIPE);
  restoreAbsent();

  await D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" });
  assert.equal(read(run.state_file).outcome, "complete");
});

test("P-4.2 after the recipe file is edited, complete is refused although the earlier receipts are unchanged", async () => {
  const { repo, run } = await build("p42", { finish: true });
  const before = receiptsOf(stateDir, run.run_id).map((r) => r.environment_sha256);
  const original = fs.readFileSync(recipeFile(repo), "utf8");
  fs.writeFileSync(recipeFile(repo), original + "\n");
  const message = await refused(D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" }));
  assert.match(message, NOT_FROM_RECIPE);
  assert.match(message, /not approved/);
  assert.deepEqual(receiptsOf(stateDir, run.run_id).map((r) => r.environment_sha256), before, "receipts untouched");
  fs.writeFileSync(recipeFile(repo), original);
  await D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" });
  assert.equal(read(run.state_file).outcome, "complete");
});

test("P-8.1 start_deployment with an inline recipe or a compose_file for a run whose repo has an approved recipe is refused, naming the approved recipe as the only source, and no Docker command runs", async () => {
  const { run, lanes } = await build("p81");
  const before = dock.calls().length;
  const inline = await refused(D.call("start_deployment", { run_id: run.run_id, lane_id: lanes[0].lane_id, recipe: { services: { web: { build: { context: "." } } } } }));
  assert.match(inline, ONLY_SOURCE);
  const file = await refused(D.call("start_deployment", { run_id: run.run_id, lane_id: lanes[0].lane_id, compose_file: "compose.yaml" }));
  assert.match(file, ONLY_SOURCE);
  const both = await refused(D.call("start_deployment", { run_id: run.run_id, recipe: { services: {} }, compose_file: "compose.yaml" }));
  assert.match(both, ONLY_SOURCE);
  assert.equal(dock.calls().length, before, "no Docker command ran");
  assert.deepEqual(read(run.state_file).runtime.compose_file, undefined);
});

test("P-8.2 the deployment is started from the recipe's inline Compose model, whatever Compose file the snapshot holds", async () => {
  const model = { services: { web: { image: "app:1", command: ["serve", "--fast"], build: { context: "." } } } };
  const snapshotCompose = "services:\n  web:\n    build: .\n    command: [\"other\"]\n  extra:\n    image: extra:1\n";
  const { repo, run, lanes } = await build("p82", {
    repoOpts: { recipeOverrides: { compose: model, services: ["web"] }, files: { "compose.yaml": snapshotCompose } },
  });
  dock.setControl({ model, exec: execRules(CLAIMS) });
  const started = await D.call("start_deployment", { run_id: run.run_id, lane_id: lanes[0].lane_id });
  const { file, model: given } = lastConfig();
  assert.equal(path.basename(file), "recipe.json", "Docker was given the recipe's model, not a file of the snapshot");
  assert.deepEqual(given, model, "exactly the recipe's services, each with the recipe's image and command");
  assert.deepEqual(Object.keys(given.services), ["web"]);
  assert.equal(started.environment_sha256, loadRecipe(repo).sha256);
  assert.ok(fs.existsSync(path.join(deploymentDir(run, started.deployment_id), "source", "compose.yaml")), "the snapshot did hold the other Compose file");
  await D.call("stop_deployment", { run_id: run.run_id, deployment_id: started.deployment_id });
});

test("P-8.3 a deployment whose listed service is not healthy after up fails to start, is stopped and yields no receipt", async () => {
  const { run, lanes } = await build("p83");
  const receiptsBefore = receiptsOf(stateDir, run.run_id).length;
  const downsBefore = dock.calls().filter((c) => c.sub === "down").length;
  dock.setControl({ exec: execRules(CLAIMS), ps: [{ ID: "c-web", Service: "web", State: "running", Health: "unhealthy" }] });
  const message = await refused(D.call("start_deployment", { run_id: run.run_id, lane_id: lanes[0].lane_id }));
  assert.match(message, /service web is not running and healthy \(running, unhealthy\)/);
  const deployments = (await D.call("get_deployment_status", { run_id: run.run_id })).deployments;
  const failed = deployments.find((d) => d.status !== "ready" && d.error);
  assert.ok(failed, "the failed deployment is recorded");
  assert.equal(failed.status, "stopped");
  assert.ok(deployments.every((d) => d.status === "stopped"), "no deployment is left running");
  assert.equal(dock.calls().filter((c) => c.sub === "down").length, downsBefore + 1, "Compose was brought down");
  assert.equal(receiptsOf(stateDir, run.run_id).length, receiptsBefore, "no receipt");
  // a service that is missing altogether fails the same way
  dock.setControl({ exec: execRules(CLAIMS), ps: [] });
  assert.match(await refused(D.call("start_deployment", { run_id: run.run_id, lane_id: lanes[0].lane_id })), /service web is not running and healthy \(no container\)/);
  dock.setControl({ exec: execRules(CLAIMS) });
});

test("P-8.4 a review run starts from its repo's approved recipe, and from the discovered Compose file when the repo has none; a PR review in a worktree of a checkout with a recipe starts from that recipe with the worktree's source", async () => {
  const review = (name, base_dir) => tools.create_run.run({ name, base_dir, lanes: ["codex", "claude-blind"], runtime: {}, confirmation_scope: "full", review_contract_version: 0 });
  const check = (run_id, deployment_id) => tools.run_claim_check.run({ run_id, deployment_id, claim: "P-1.1", service: "web", argv: ["echo", "P-1.1: ok"], expected: "P-1.1: ok", observation: "it holds" });
  dock.setControl({ exec: execRules(CLAIMS.concat("P-1.1")) });

  // a plan review in a repo with an approved recipe
  const repo = makeRepo(root, "p84-recipe", { stateDir });
  const { run_id } = await review("p84 recipe", repo);
  const started = await tools.start_deployment.run({ run_id });
  assert.equal(path.basename(configFile()), "recipe.json");
  assert.equal(started.environment_sha256, loadRecipe(repo).sha256);
  const receipt = await check(run_id, started.deployment_id);
  assert.equal(receipt.outcome, "verified");
  assert.equal(receipt.environment_sha256, loadRecipe(repo).sha256);
  await tools.stop_deployment.run({ run_id, deployment_id: started.deployment_id });
  assert.match(await refused(tools.start_deployment.run({ run_id, compose_file: "compose.yaml" })), ONLY_SOURCE);

  // a repo with no recipe file starts from the Compose file it holds, as before
  const bare = makeRepo(root, "p84-bare", { stateDir, recipe: "none" });
  const plain = await review("p84 bare", bare);
  const discovered = await tools.start_deployment.run({ run_id: plain.run_id });
  assert.equal(path.basename(configFile()), "compose.yaml");
  assert.equal(discovered.environment_sha256, undefined);
  assert.equal((await check(plain.run_id, discovered.deployment_id)).environment_sha256, undefined);
  await tools.stop_deployment.run({ run_id: plain.run_id, deployment_id: discovered.deployment_id });

  // a PR review: a detached worktree of a checkout with an approved recipe; the source is the worktree's
  const tree = path.join(root, "p84-tree");
  git(repo, "worktree", "add", "--detach", tree, "HEAD");
  write(path.join(tree, "from-the-worktree.txt"), "pr head\n");
  const pr = await review("p84 pr", tree);
  const fromTree = await tools.start_deployment.run({ run_id: pr.run_id });
  assert.equal(path.basename(configFile()), "recipe.json");
  assert.equal(fromTree.environment_sha256, loadRecipe(repo).sha256, "the checkout's recipe");
  assert.equal(fs.readFileSync(path.join(deploymentDir(pr, fromTree.deployment_id), "source", "from-the-worktree.txt"), "utf8"), "pr head\n");
  await tools.stop_deployment.run({ run_id: pr.run_id, deployment_id: fromTree.deployment_id });
});

// ---- P-8.5: a workspace build

const wsRecipe = (service, extra = {}) => recipeFor({
  compose: { services: { [service]: { build: { context: "." }, volumes: [{ type: "bind", source: ".", target: "/app" }] } }, ...extra },
  services: [service],
});

// a workspace of two repos: `alpha` at ./alpha and `deep` (an alias that is not its path) at ./nested/deep
function workspace(name, overrides = {}) {
  const ws = path.join(root, name);
  fs.mkdirSync(path.join(ws, "nested"), { recursive: true });
  write(path.join(ws, ".spec-workspace.json"), { id: name, repos: { deep: "nested/deep" } });
  const alpha = makeRepo(ws, "alpha", { stateDir, files: { "marker.txt": "alpha\n" }, recipeOverrides: overrides.alpha ?? wsRecipe("web-alpha") });
  const deep = makeRepo(path.join(ws, "nested"), "deep", { stateDir, files: { "marker.txt": "deep\n" }, recipeOverrides: overrides.deep ?? wsRecipe("web-deep") });
  return { ws, alpha, deep };
}
const wsModel = { services: { "web-alpha": { build: { context: "." } }, "web-deep": { build: { context: "." } } } };
// every check runs in the workspace's first service
const wsRuntime = { checks: Object.fromEntries(claimsOf({ steps: 2 }).map((c) => [c, { ...checkFor(c), service: "web-alpha" }])) };
const wsCall = (ws, plan) => ({ plan_path: plan, workspace: ws, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: wsRuntime });

test("P-8.5 a workspace deployment is the union of the repos' recipes with the PD-7 hash, each service bound to its own repo's directory; a repeated service, volume or config name is a preflight problem; editing one repo's recipe refuses complete", async () => {
  // two repos defining one name are a preflight problem, for each kind of name
  for (const [kind, alpha, deep] of [
    ["service", wsRecipe("web-same"), wsRecipe("web-same")],
    ["volume", wsRecipe("web-alpha", { volumes: { data: {} } }), wsRecipe("web-deep", { volumes: { data: {} } })],
    ["config", wsRecipe("web-alpha", { configs: { conf: { content: "a" } } }), wsRecipe("web-deep", { configs: { conf: { content: "b" } } })],
  ]) {
    const { ws } = workspace(`ws-dup-${kind}`, { alpha, deep });
    const plan = writePlan(root, `ws-dup-${kind}`, { repos: ["alpha", "deep"], steps: 2 });
    const before = dock.calls().length;
    const pre = await tools.preflight_impl_run.run(wsCall(ws, plan));
    assert.equal(pre.ready, false, kind);
    assert.match(pre.environment.filter((e) => !e.ok).map((e) => e.detail).join("\n"), new RegExp(`${kind} name \\S+ is defined by both alpha and deep`), kind);
    assert.equal(dock.calls().length, before, `${kind}: no Docker command`);
  }

  const { ws, alpha, deep } = workspace("ws-p85");
  dock.setControl({ model: wsModel, exec: execRules(claimsOf({ steps: 2 })) });
  const run = await createNewRulesBuild(tools, root, { name: "ws-p85", workspace: ws, plan_opts: { steps: 2, repos: ["alpha", "deep"] }, runtime: wsRuntime });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  const iterations = [];
  for (const i of [1, 2]) {
    iterations.push(await D.iterate(run, `T-${i}`, ECHO(i)));
    await D.attest(run, iterations.at(-1).lane.lane_id, `T-${i}`);
  }

  // PD-7's hash: the SHA-256 of the sorted alias:hash lines
  const expected = sha256([`alpha:${loadRecipe(alpha).sha256}`, `deep:${loadRecipe(deep).sha256}`].join("\n"));
  const receipts = receiptsOf(stateDir, run.run_id);
  assert.ok(receipts.length > 0 && receipts.every((r) => r.environment_sha256 === expected), "every receipt carries the workspace hash");

  // the model given to Docker holds both repos' listed services, each bound to its own repo's directory
  const started = await D.call("start_deployment", { run_id: run.run_id, lane_id: iterations[0].lane.lane_id });
  assert.equal(started.environment_sha256, expected);
  const { model } = lastConfig();
  assert.deepEqual(Object.keys(model.services).sort(), ["web-alpha", "web-deep"]);
  const source = path.join(deploymentDir(run, started.deployment_id), "source");
  for (const [service, marker] of [["web-alpha", "alpha"], ["web-deep", "deep"]]) {
    const bound = path.resolve(source, model.services[service].volumes[0].source);
    assert.equal(fs.readFileSync(path.join(bound, "marker.txt"), "utf8"), `${marker}\n`, `${service} is bound to the ${marker} repo`);
  }
  await D.call("stop_deployment", { run_id: run.run_id, deployment_id: started.deployment_id });

  // complete: refused once one repo's recipe is edited
  await D.merge(run);
  await D.gateReview(run);
  const original = fs.readFileSync(recipeFile(deep), "utf8");
  fs.writeFileSync(recipeFile(deep), original + "\n");
  const message = await refused(D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" }));
  assert.match(message, NOT_FROM_RECIPE);
  assert.match(message, /deep/);
  fs.writeFileSync(recipeFile(deep), original);
  await D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" });
  assert.equal(read(run.state_file).outcome, "complete");
});

test("P-8.6 an unapproved recipe refuses start_deployment before any Docker command; restored and approved again it starts; a changed file that is approved instead needs a new build and refuses complete", async () => {
  const { repo, run, lanes } = await build("p86");
  const original = fs.readFileSync(recipeFile(repo), "utf8");
  const before = dock.calls().length;
  fs.writeFileSync(recipeFile(repo), original + " ");
  const unapproved = await refused(D.call("start_deployment", { run_id: run.run_id, lane_id: lanes[0].lane_id }));
  assert.match(unapproved, /changed since it was approved/);
  assert.equal(dock.calls().length, before, "no Docker command ran");
  // the automatic checks go through the same path
  fs.writeFileSync(recipeFile(repo), original);
  recordApproval(stateDir, repo);
  const started = await D.call("start_deployment", { run_id: run.run_id, lane_id: lanes[0].lane_id });
  assert.equal(started.environment_sha256, sha256(original));
  await D.call("stop_deployment", { run_id: run.run_id, deployment_id: started.deployment_id });
  await D.call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });

  // a build whose recipe is approved again with other content
  const second = await build("p86b", { finish: true });
  const text = fs.readFileSync(recipeFile(second.repo), "utf8");
  fs.writeFileSync(recipeFile(second.repo), text + " ");
  recordApproval(stateDir, second.repo);
  const mark = dock.calls().length;
  const startMessage = await refused(D.call("start_deployment", { run_id: second.run.run_id }));
  assert.match(startMessage, /start a new build under the new recipe/);
  assert.equal(dock.calls().length, mark, "no Docker command ran");
  const completeMessage = await refused(D.call("close_impl_run", { run_id: second.run.run_id, outcome: "complete", reason: "fixture" }));
  assert.match(completeMessage, /start a new build under the new recipe/);
  assert.match(completeMessage, NOT_FROM_RECIPE);
  // approving the original content again is what the build was created under
  fs.writeFileSync(recipeFile(second.repo), text);
  recordApproval(stateDir, second.repo);
  await D.call("close_impl_run", { run_id: second.run.run_id, outcome: "complete", reason: "fixture" });
});
