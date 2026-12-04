// The build creation gate: `create_impl_run` and its dry run stamp a new build `rules: 2` and refuse what the new rules
// refuse (no `runtime`, a claim with no proof or reason, an unapproved recipe, a checkout that is not the base branch's tip).
// In-process, with the fake docker (test/fixtures/fake-docker/docker) standing in for Docker. This file never calls the
// old-rules setter; the legacy half of P-1.3 runs a child server through test/legacy-server.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, write, read, git, makeRepo, makeWorkspace, writePlan, claimsOf, runtimeFor, execRules, createNewRulesBuild,
  refused, installFakeDocker, receiptsOf, drivers, passingPreflight,
} from "./helpers/realign.mjs";
import { loadRecipe, stateDirFor } from "../server/environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-creation-gate-");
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
const dock = installFakeDocker(root, { exec: execRules(claimsOf({ steps: 3 })) });
const D = drivers(tools);

const hasRunDir = (repo) => fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json"));
const noBranches = (repo) => git(repo, "branch", "--list", "spec-ralph/*") === "";
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const importCommand = (repo) => `node ${shq(path.join(TRACKER, "bin", "import-environment.mjs"))} ${shq(repo)}`;
const approveScript = (repo) => `${path.join(TRACKER, "bin", "approve-environment.mjs")}`;

test("P-1.1 create_impl_run with an approved recipe and no runtime is refused naming runtime, with or without light, and creates nothing; with runtime and a check per claim it is created", async () => {
  const repo = makeRepo(root, "p11", { stateDir });
  const plan = writePlan(root, "p11");
  const base = { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null } };
  const plain = await refused(tools.create_impl_run.run(base));
  assert.match(plain, /`runtime` is missing/);
  const light = await refused(tools.create_impl_run.run({ ...base, light: true }));
  assert.match(light, /`runtime` is missing/);
  assert.equal(hasRunDir(repo), false, "no tracker file");
  assert.ok(noBranches(repo), "no integration branch");
  // the dry run lists the same problem
  const dry = await tools.preflight_impl_run.run(base);
  assert.equal(dry.ready, false);
  assert.match(dry.problems.join("\n"), /`runtime` is missing/);
  const build = await createNewRulesBuild(tools, root, { name: "p11", repo, plan });
  assert.equal(build.resumed, false);
  assert.equal(build.rules, 2);
  assert.equal(read(build.state_file).rules, 2);
});

test("P-1.2 a workspace plan whose repos have approved recipes and no runtime is refused naming runtime and creates nothing; with runtime and a check per claim it is created", async () => {
  const { ws, repos } = makeWorkspace(root, "ws-p12", ["alpha", "beta"], { stateDir });
  const plan = writePlan(root, "p12", { repos: ["alpha", "beta"], steps: 2 });
  const base = { plan_path: plan, workspace: ws, path_env: process.env.PATH, qa_mcp_servers: { playwright: null } };
  assert.match(await refused(tools.create_impl_run.run(base)), /`runtime` is missing/);
  for (const repo of Object.values(repos)) { assert.equal(hasRunDir(repo), false); assert.ok(noBranches(repo)); }
  assert.equal(fs.existsSync(path.join(ws, ".spec-ralph", "runs")), false, "no run directory");
  const build = await createNewRulesBuild(tools, root, { name: "p12", workspace: ws, plan, plan_opts: { steps: 2 } });
  const state = read(build.state_file);
  assert.equal(state.rules, 2);
  assert.deepEqual(state.environment, { alpha: loadRecipe(repos.alpha).sha256, beta: loadRecipe(repos.beta).sha256 });
});

// ---- P-1.3: a server a person starts (launcher or direct) never accepts a build without runtime; a test-wired one does

// one process per batch of tool calls: initialize, the calls, end of input (the server answers every line before it exits)
function serve(command, args, env, calls) {
  const lines = [{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } }]
    .concat(calls.map(([name, argv], i) => ({ jsonrpc: "2.0", id: i + 2, method: "tools/call", params: { name, arguments: argv } })));
  const childEnv = { ...process.env, ...env };
  delete childEnv.REVIEW_TRACKER_NO_STDIO; // this process's own setting: a server a person starts serves on standard input
  const ran = spawnSync(command, args, { input: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", encoding: "utf8", env: childEnv, timeout: 60000 });
  const out = {};
  for (const line of ran.stdout.split("\n").filter(Boolean)) {
    const m = JSON.parse(line);
    if (m.id >= 2) out[m.id - 2] = { error: m.result?.isError === true, text: m.result?.content?.[0]?.text ?? "" };
  }
  assert.equal(ran.status, 0, ran.stderr);
  return out;
}

test("P-1.3 a server started through its launcher or run directly refuses a build with no runtime whatever its environment holds, and creates it once runtime is added; a test-wired server creates it with rules_note and no stamp", async () => {
  const child = path.join(root, "child-state");
  fs.mkdirSync(child, { recursive: true });
  const env = { REVIEW_TRACKER_STATE_DIR: child, REVIEW_TRACKER_LEGACY_RULES: "1", REVIEW_TRACKER_JEV_FAKE: "1", HOME: path.join(root, "home") };
  const launcher = path.join(TRACKER, "bin", "review-tracker.sh");
  const direct = path.join(TRACKER, "server", "review-tracker.mjs");
  for (const [label, command, args] of [["launcher", "/bin/sh", [launcher]], ["direct", process.execPath, [direct]]]) {
    const repo = makeRepo(root, `p13-${label}`, { stateDir: child });
    const plan = writePlan(root, `p13-${label}`);
    const base = { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null } };
    const claims = claimsOf({ steps: 3 });
    const out = serve(command, args, env, [
      ["create_impl_run", base],
      // no parameter turns old rules on, whatever its name
      ["create_impl_run", { ...base, legacy_rules: true, rules: 1, old_rules: true, legacy: true }],
    ]);
    // the server answers the lines of one batch concurrently: the preflight finishes before the creation starts
    const pre = serve(command, args, env, [["preflight_impl_run", { ...base, runtime: runtimeFor(claims) }]]);
    const created = serve(command, args, env, [["create_impl_run", { ...base, runtime: runtimeFor(claims) }]]);
    assert.equal(out[0].error, true, label);
    assert.match(out[0].text, /`runtime` is missing/, label);
    assert.equal(out[1].error, true, label);
    assert.match(out[1].text, /`runtime` is missing/, label);
    assert.equal(pre[0].error, false, `${label}: ${pre[0].text}`);
    assert.equal(JSON.parse(pre[0].text).ready, true, `${label}: ${pre[0].text}`);
    assert.equal(created[0].error, false, `${label}: ${created[0].text}`);
    const built = JSON.parse(created[0].text);
    assert.equal(built.rules, 2, label);
    const state = read(built.state_file);
    assert.equal(state.rules, 2);
    assert.equal(state.rules_note, undefined);
  }
  // test code turned the setter on: the same build is created without the stamp, with the note, and impl_status returns it
  const repo = makeRepo(root, "p13-legacy", { stateDir: child, recipe: "none" });
  const plan = writePlan(root, "p13-legacy");
  const wrapper = path.join(HERE, "legacy-server.mjs");
  const legacy = serve(process.execPath, [wrapper, direct], env, [["create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null } }]]);
  assert.equal(legacy[0].error, false, legacy[0].text);
  const made = JSON.parse(legacy[0].text);
  const state = read(made.state_file);
  assert.equal(state.rules, undefined);
  assert.equal(state.rules_note, "legacy rules (test harness)");
  assert.equal(made.rules_note, "legacy rules (test harness)");
  const status = serve(process.execPath, [wrapper, direct], env, [["impl_status", { run_id: made.run_id }]]);
  assert.equal(JSON.parse(status[0].text).rules_note, "legacy rules (test harness)");
  assert.equal(JSON.parse(status[0].text).rules, undefined);
});

test("P-2.1 with runtime set and no check or reason for AC-2 and AC-3, creation is refused naming both, whether or not require_runtime_coverage is passed", async () => {
  const repo = makeRepo(root, "p21", { stateDir });
  const plan = writePlan(root, "p21");
  const runtime = runtimeFor(["AC-1"]);
  const base = { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime };
  for (const extra of [{}, { require_runtime_coverage: false }, { require_runtime_coverage: true }]) {
    const message = await refused(tools.create_impl_run.run({ ...base, ...extra }));
    assert.match(message, /runtime check missing for AC-2/, JSON.stringify(extra));
    assert.match(message, /runtime check missing for AC-3/, JSON.stringify(extra));
    assert.doesNotMatch(message, /missing for AC-1/, JSON.stringify(extra));
  }
  assert.equal(hasRunDir(repo), false);
});

test("P-2.2 an unprovable reason for AC-3 with checks for the rest creates the build and stores proof_reasons; a key that is no claim, or an empty reason, is refused", async () => {
  const repo = makeRepo(root, "p22", { stateDir });
  const plan = writePlan(root, "p22");
  const claims = claimsOf({ steps: 3 });
  const base = { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null } };
  const rest = runtimeFor(claims.filter((c) => c !== "AC-3"));
  // refusals first: an open build would turn the next call into a resume
  assert.match(await refused(tools.create_impl_run.run({ ...base, runtime: rest, unprovable: { "AC-3": "needs the vendor sandbox", "AC-9": "no such claim" } })), /unprovable\[AC-9\] is not a claim of this plan/);
  assert.match(await refused(tools.create_impl_run.run({ ...base, runtime: rest, unprovable: { "AC-3": "" } })), /unprovable\[AC-3\] needs a reason/);
  assert.match(await refused(tools.create_impl_run.run({ ...base, runtime: rest, unprovable: { "AC-3": "   " } })), /unprovable\[AC-3\] needs a reason/);
  // a claim with both a check and a reason
  assert.match(await refused(tools.create_impl_run.run({ ...base, runtime: runtimeFor(claims), unprovable: { "AC-3": "needs the vendor sandbox" } })), /AC-3 has both a runtime check and an unprovable reason/);
  assert.equal(hasRunDir(repo), false);
  const accepted = { ...base, runtime: rest, unprovable: { "AC-3": "needs the vendor sandbox" } };
  await passingPreflight(tools, root, accepted);
  const build = await tools.create_impl_run.run(accepted);
  const state = read(build.state_file);
  assert.equal(state.proof_reasons["AC-3"], "needs the vendor sandbox");
  assert.deepEqual(Object.keys(state.proof_reasons), ["AC-3"]);
  assert.equal(state.rules, 2);
});

// ---- P-2.3 drivers

const ECHO = (i) => `mkdir -p src && echo ${i} > src/f${i}.txt`;
// a build with AC-3 stated unprovable, its three lanes recorded and attested
async function buildWithLanes(name) {
  const repo = makeRepo(root, name, { stateDir });
  const run = await createNewRulesBuild(tools, root, { name, repo, unprovable: { "AC-3": "needs the vendor sandbox" } });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }, { task_id: "T-3" }] });
  for (const i of [1, 2, 3]) {
    const { lane, rec } = await D.iterate(run, `T-${i}`, ECHO(i));
    assert.equal(rec.lane_status, "attesting", `T-${i}`);
    const at = await D.attest(run, lane.lane_id, `T-${i}`);
    assert.equal(at.task_status, "done", `T-${i}`);
  }
  return { run, repo };
}

test("P-2.3 a build whose AC-3 has only a stated reason records its lanes, merge and gate and closes complete with receipts for every other claim and none for AC-3; a missing receipt for AC-2 is refused at the merge record", async () => {
  // AC-2 has no receipt at the merge: refused there, naming AC-2 and not AC-3
  const bad = await buildWithLanes("p23-bad");
  assert.deepEqual([...new Set(receiptsOf(stateDir, bad.run.run_id).map((r) => r.claim))].sort(), ["AC-1", "AC-2"], "the lanes' receipts: none for AC-3");
  dock.setControl({ exec: execRules(["AC-1", "AC-3"]) });
  await D.assignMerge(bad.run);
  const message = await refused(D.call("record_wave_merge", { run_id: bad.run.run_id }));
  assert.match(message, /OrbStack evidence required for AC-2\b/);
  assert.doesNotMatch(message, /AC-3/);
  await D.call("close_impl_run", { run_id: bad.run.run_id, outcome: "aborted" });

  // every claim but AC-3 has its receipt: the merge, the gate and complete are accepted
  dock.setControl({ exec: execRules(claimsOf({ steps: 3 })) });
  const { run } = await buildWithLanes("p23-good");
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true);
  assert.deepEqual(Object.keys(merged.runtime_evidence ?? {}).sort(), ["AC-1", "AC-2"]);
  const gate = await D.gateReview(run);
  assert.equal(gate.gate, "OPEN");
  assert.equal(read(run.state_file).waves.at(-1).gate.status, "OPEN");
  await D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" });
  const state = read(run.state_file);
  assert.equal(state.outcome, "complete");
  const receipts = receiptsOf(stateDir, run.run_id);
  const verified = new Set(receipts.filter((r) => r.outcome === "verified").map((r) => r.claim));
  assert.deepEqual([...verified].sort(), ["AC-1", "AC-2"]);
  assert.ok(!receipts.some((r) => r.claim === "AC-3"), "no receipt for AC-3");
  assert.equal(state.proof_reasons["AC-3"], "needs the vendor sandbox");
});

test("P-5.1 create_impl_run on a repo with no approval record, and on one whose recipe changed after approval, is refused with the approval command and that repo's path", async () => {
  for (const [label, recipe, reason] of [["unapproved", "unapproved", /no approval record/], ["edited", "edited", /changed since it was approved/]]) {
    const repo = makeRepo(root, `p51-${label}`, { stateDir, recipe });
    const plan = writePlan(root, `p51-${label}`);
    const message = await refused(createNewRulesBuild(tools, root, { name: `p51-${label}`, repo, plan }));
    assert.match(message, reason, label);
    assert.ok(message.includes(`${approveScript(repo)}`), label);
    assert.ok(message.includes(repo), `${label}: names the repo`);
    assert.match(message, /node '?[^\n]*approve-environment\.mjs'? '?[^\n]*p51-/, `${label}: the command line`);
    assert.equal(hasRunDir(repo), false, label);
  }
  // a repo with no recipe file at all
  const bare = makeRepo(root, "p51-none", { stateDir, recipe: "none" });
  const message = await refused(createNewRulesBuild(tools, root, { name: "p51-none", repo: bare, plan: writePlan(root, "p51-none") }));
  assert.ok(message.includes(importCommand(bare)), "names the import command for that repo");
  assert.ok(message.includes(`/spec-environment ${bare}`), "names /spec-environment for that repo");
  assert.ok(!message.includes("approve-environment.mjs"), "does not offer the approval command");
});

test("P-5.2 a workspace build where one of two repos has no approved recipe is refused naming that repo and not the other", async () => {
  const { ws, repos } = makeWorkspace(root, "ws-p52", ["orders", "billing"], { stateDir, perRepo: { billing: { recipe: "unapproved" } } });
  const plan = writePlan(root, "p52", { repos: ["orders", "billing"], steps: 2 });
  const message = await refused(createNewRulesBuild(tools, root, { name: "p52", workspace: ws, plan, plan_opts: { steps: 2 } }));
  assert.ok(message.includes("billing"), "names the repo without an approved recipe");
  assert.ok(message.includes(repos.billing));
  assert.ok(!message.includes("orders"), "does not name the other");
  assert.ok(!message.includes(repos.orders));
  assert.equal(fs.existsSync(path.join(ws, ".spec-ralph", "runs")), false);
});

// ---- creation gate rules without a pin of their own: they hold on the routine path, so they are checked here too

test("the dry run lists every new-rules refusal together, and a call that names a recipe or setup commands is refused", async () => {
  const repo = makeRepo(root, "extra-dry", { stateDir, recipe: "unapproved" });
  const plan = writePlan(root, "extra-dry");
  const call = { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, setup_cmds: ["npm ci"], runtime: { recipe: { services: {} }, checks: {} } };
  const dry = await tools.preflight_impl_run.run(call);
  assert.equal(dry.ready, false);
  const text = dry.problems.join("\n");
  for (const want of [/runtime\.recipe is not accepted/, /setup_cmds is not accepted/, /runtime check missing for AC-1/, /not approved/]) assert.match(text, want);
  assert.match(await refused(tools.create_impl_run.run({ ...call, runtime: { compose_file: "compose.yaml" } })), /runtime\.compose_file is not accepted/);
});

test("a checkout that is not the tip of the recipe's base branch is refused, and the recipe's setup commands are the build's", async () => {
  const repo = makeRepo(root, "extra-base", { stateDir, recipeOverrides: { setup_cmds: ["true"] } });
  git(repo, "checkout", "-q", "-b", "side");
  write(path.join(repo, "later.txt"), "later\n");
  git(repo, "add", "later.txt");
  git(repo, "commit", "-qm", "later");
  const plan = writePlan(root, "extra-base");
  const message = await refused(createNewRulesBuild(tools, root, { name: "extra-base", repo, plan }));
  assert.match(message, /is not the tip of main/);
  git(repo, "checkout", "-q", "main");
  const build = await createNewRulesBuild(tools, root, { name: "extra-base", repo, plan });
  assert.deepEqual(read(build.state_file).setup_cmds, ["true"]);
  // resume: the open build is returned as it was, whatever the call carries
  const again = await tools.create_impl_run.run({ plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null } });
  assert.equal(again.resumed, true);
  assert.equal(again.run_id, build.run_id);
});

test("the server reads an approval from the directory the approval command writes to when REVIEW_TRACKER_STATE_DIR is unset", async () => {
  const xdg = path.join(root, "xdg");
  const saved = { dir: process.env.REVIEW_TRACKER_STATE_DIR, xdg: process.env.XDG_STATE_HOME };
  delete process.env.REVIEW_TRACKER_STATE_DIR;
  process.env.XDG_STATE_HOME = xdg;
  try {
    const where = stateDirFor(process.env);
    assert.equal(where, path.join(xdg, "review-tracker"));
    // the approval is recorded where the command would record it, and the server (which kept its own run index) finds it there
    const repo = makeRepo(root, "extra-xdg", { stateDir: where });
    const build = await createNewRulesBuild(tools, root, { name: "extra-xdg", repo });
    assert.equal(read(build.state_file).rules, 2);
  } finally {
    process.env.REVIEW_TRACKER_STATE_DIR = saved.dir;
    if (saved.xdg === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = saved.xdg;
  }
});
