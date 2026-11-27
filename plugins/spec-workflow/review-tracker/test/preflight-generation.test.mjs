// The generation of a preflight (PD-1, PD-2): a pass record is written only while the token its preflight reserved is still
// current, and a record is accepted only when its stored token is the current one. A preflight that a newer preflight or a
// build creation replaced writes nothing, and a creation replaces the generation of the repos it consumed a pass for.
// In-process with the fake docker; every directory is under os.tmpdir() (tmpRoot).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, write, read, makeRepo, makeWorkspace, writePlan, claimsOf, runtimeFor, refused, installFakeDocker, drivers,
} from "./helpers/realign.mjs";
import { readPassRecord, writePassRecord, reservePassGeneration, currentPassGeneration, recordApproval, recipeRoot } from "../server/environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-preflight-generation-");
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

const q = (p) => `'${p}'`;
const callFor = (repo, plan, steps = 3) => ({
  plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(claimsOf({ steps })),
});
const wsCallFor = (ws, plan, steps = 2) => ({
  plan_path: plan, workspace: ws, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(claimsOf({ steps })),
});
const passOf = (repo) => readPassRecord(stateDir, repo);
const passPath = (repo) => path.join(stateDir, "preflight", `${crypto.createHash("sha256").update(recipeRoot(repo)).digest("hex")}.json`);
const dir = (name) => { const d = path.join(root, `ctl-${name}`); fs.mkdirSync(d, { recursive: true }); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a setup command that says it started (a file) and then waits for the file the test creates
const holdCmd = (ctl) => `touch ${q(path.join(ctl, "started"))}; while [ ! -f ${q(path.join(ctl, "go"))} ]; do sleep 0.05; done`;

// Start a preflight that is held inside its setup command; resolves, with the preflight's promise, once the command runs.
async function startHeld(call, ctl) {
  let settled = false;
  const running = tools.preflight_impl_run.run(call).finally(() => { settled = true; });
  while (!fs.existsSync(path.join(ctl, "started"))) {
    assert.equal(settled, false, "the preflight ended before its setup command ran");
    await sleep(20);
  }
  return { running, release: () => fs.writeFileSync(path.join(ctl, "go"), "go") };
}

const hold = (ctl) => ({ setup_cmds: [holdCmd(ctl)] });
const replacedItem = (result) => (result.environment ?? []).filter((e) => !e.ok && /newer preflight or a build creation replaced/.test(e.detail));

test("P-4.1 reserving a generation twice gives two tokens; a record written with the replaced one is refused and leaves nothing, a record written with the current one carries it", () => {
  const repo = makeRepo(root, "p41", { stateDir });
  assert.equal(currentPassGeneration(stateDir, repo), null);
  const a = reservePassGeneration(stateDir, repo);
  const b = reservePassGeneration(stateDir, repo);
  assert.equal(typeof a, "string");
  assert.equal(typeof b, "string");
  assert.notEqual(a, b);
  assert.equal(currentPassGeneration(stateDir, repo), b);
  const record = { recipe_sha256: "a".repeat(64), base_commit: "abc", path_env: "/bin", repos: [repo] };
  assert.equal(writePassRecord(stateDir, repo, record, a), null);
  assert.equal(passOf(repo), null);
  const written = writePassRecord(stateDir, repo, record, b);
  assert.equal(written.generation, b);
  assert.equal(passOf(repo).generation, b);
  // reserving again deletes the record
  const c = reservePassGeneration(stateDir, repo);
  assert.notEqual(c, b);
  assert.equal(passOf(repo), null);
});

test("P-4.2 a preflight that a newer preflight replaced while it ran reports ready false with the replaced item, leaves no pass record, and create_impl_run is refused", async () => {
  const ctl = dir("p42");
  const repo = makeRepo(root, "p42", { stateDir, recipeOverrides: hold(ctl) });
  const plan = writePlan(root, "p42");
  const callA = callFor(repo, plan);
  const held = await startHeld(callA, ctl);
  // preflight B on the same repo is refused early (its plan does not exist) but has reserved a new generation
  const b = await tools.preflight_impl_run.run({ ...callA, plan_path: path.join(root, "no-such-plan.md") });
  assert.equal(b.ready, false);
  held.release();
  const a = await held.running;
  assert.equal(a.ready, false, JSON.stringify(a));
  assert.equal(replacedItem(a).length, 1, JSON.stringify(a.environment));
  assert.equal(passOf(repo), null);
  assert.equal(fs.existsSync(passPath(repo)), false);
  assert.match(await refused(tools.create_impl_run.run(callA)), /no preflight pass matches/);
  assert.equal(fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json")), false);
});

test("P-4.3 a pass record on disk whose generation is not the repo's current one is refused by create_impl_run", async () => {
  const repo = makeRepo(root, "p43", { stateDir });
  const plan = writePlan(root, "p43");
  const call = callFor(repo, plan);
  const pre = await tools.preflight_impl_run.run(call);
  assert.equal(pre.ready, true, JSON.stringify(pre));
  const record = passOf(repo);
  assert.equal(record.generation, currentPassGeneration(stateDir, repo));
  // a later reservation, then the earlier record put back by hand: every field matches but the generation
  reservePassGeneration(stateDir, repo);
  assert.equal(passOf(repo), null);
  write(passPath(repo), record);
  assert.deepEqual(passOf(repo), record);
  assert.notEqual(record.generation, currentPassGeneration(stateDir, repo));
  assert.match(await refused(tools.create_impl_run.run(call)), /no preflight pass matches/);
  assert.equal(fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json")), false);
});

test("P-4.4 a workspace preflight in which one repo's generation is replaced while it runs leaves no pass record for either repo and is not ready", async () => {
  const ctl = dir("p44");
  const { ws, repos } = makeWorkspace(root, "ws-p44", ["alpha", "beta"], { stateDir });
  // alpha is where the preflight is held; beta is the repo whose generation is replaced
  const recipe = read(path.join(repos.alpha, ".spec-ralph", "environment.json"));
  write(path.join(repos.alpha, ".spec-ralph", "environment.json"), { ...recipe, ...hold(ctl) });
  recordApproval(stateDir, repos.alpha);
  dock.setControl({ model: { services: { "web-alpha": { build: { context: "." } }, "web-beta": { build: { context: "." } } } } });
  const plan = writePlan(root, "p44", { repos: ["alpha", "beta"], steps: 2 });
  const call = wsCallFor(ws, plan);
  const held = await startHeld(call, ctl);
  const replaced = reservePassGeneration(stateDir, repos.beta);
  held.release();
  const result = await held.running;
  assert.equal(result.ready, false, JSON.stringify(result));
  assert.equal(replacedItem(result).length, 1, JSON.stringify(result.environment));
  assert.equal(passOf(repos.alpha), null, "alpha's record, written first, is removed");
  assert.equal(passOf(repos.beta), null);
  assert.equal(currentPassGeneration(stateDir, repos.beta), replaced);
  assert.match(await refused(tools.create_impl_run.run(call)), /no preflight pass matches/);
  dock.setControl({});
});

test("P-4.5 writePassRecord with no generation, after a reservation, writes nothing", () => {
  const repo = makeRepo(root, "p45", { stateDir });
  reservePassGeneration(stateDir, repo);
  const record = { recipe_sha256: "a".repeat(64), base_commit: "abc", path_env: "/bin", repos: [repo] };
  assert.equal(writePassRecord(stateDir, repo, record), null);
  assert.equal(writePassRecord(stateDir, repo, record, undefined), null);
  assert.equal(passOf(repo), null);
  assert.equal(fs.existsSync(passPath(repo)), false);
});

test("P-5.1 one preflight that passes, then create_impl_run with the same arguments creates the build and leaves no pass record", async () => {
  const repo = makeRepo(root, "p51", { stateDir });
  const plan = writePlan(root, "p51");
  const call = callFor(repo, plan);
  const pre = await tools.preflight_impl_run.run(call);
  assert.equal(pre.ready, true, JSON.stringify(pre));
  assert.ok(passOf(repo));
  const built = await tools.create_impl_run.run(call);
  assert.equal(built.resumed, false);
  assert.equal(passOf(repo), null);
  await D.call("close_impl_run", { run_id: built.run_id, outcome: "aborted" });
});

test("P-5.2 after create_impl_run consumes a pass, the repo's generation is a new token and the consumed one writes nothing", async () => {
  const repo = makeRepo(root, "p52", { stateDir });
  const plan = writePlan(root, "p52");
  const call = callFor(repo, plan);
  const pre = await tools.preflight_impl_run.run(call);
  assert.equal(pre.ready, true, JSON.stringify(pre));
  const record = passOf(repo);
  const g = record.generation;
  assert.equal(typeof g, "string");
  assert.equal(currentPassGeneration(stateDir, repo), g);
  const built = await tools.create_impl_run.run(call);
  assert.equal(built.resumed, false);
  const now = currentPassGeneration(stateDir, repo);
  assert.equal(typeof now, "string");
  assert.notEqual(now, g);
  const { generation: _g, passed_at: _p, ...fields } = record;
  assert.equal(writePassRecord(stateDir, repo, fields, g), null);
  assert.equal(passOf(repo), null);
  await D.call("close_impl_run", { run_id: built.run_id, outcome: "aborted" });
});

test("P-5.3 a workspace preflight writes a record per repo; after create_impl_run neither repo has a record, each generation changed, and the consumed tokens write nothing", async () => {
  const { ws, repos } = makeWorkspace(root, "ws-p53", ["alpha", "beta"], { stateDir });
  dock.setControl({ model: { services: { "web-alpha": { build: { context: "." } }, "web-beta": { build: { context: "." } } } } });
  const plan = writePlan(root, "p53", { repos: ["alpha", "beta"], steps: 2 });
  const call = wsCallFor(ws, plan);
  const pre = await tools.preflight_impl_run.run(call);
  assert.equal(pre.ready, true, JSON.stringify(pre));
  const records = { alpha: passOf(repos.alpha), beta: passOf(repos.beta) };
  assert.ok(records.alpha && records.beta);
  const g1 = records.alpha.generation;
  const g2 = records.beta.generation;
  assert.notEqual(g1, g2);
  const built = await tools.create_impl_run.run(call);
  assert.equal(built.resumed, false);
  assert.equal(passOf(repos.alpha), null);
  assert.equal(passOf(repos.beta), null);
  assert.notEqual(currentPassGeneration(stateDir, repos.alpha), g1);
  assert.notEqual(currentPassGeneration(stateDir, repos.beta), g2);
  const fieldsOf = ({ generation: _g, passed_at: _p, ...rest }) => rest;
  assert.equal(writePassRecord(stateDir, repos.alpha, fieldsOf(records.alpha), g1), null);
  assert.equal(writePassRecord(stateDir, repos.beta, fieldsOf(records.beta), g2), null);
  assert.equal(passOf(repos.alpha), null);
  assert.equal(passOf(repos.beta), null);
  await D.call("close_impl_run", { run_id: built.run_id, outcome: "aborted" });
  dock.setControl({});
});
