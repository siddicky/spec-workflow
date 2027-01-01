import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PLUGIN_ROOT, TRACKER_ROOT, putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { claimsOf, createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, makeWorkspace, planText, read, write } from "./helpers/realign.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-run-records-");
putRealGitFirstOnPath();

const PLAN = { steps: 1 };
installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(claimsOf(PLAN)) });

const { tools } = await import("../server/review-tracker.mjs");
const { keepRecord, pluginVersion } = await import("../server/run-records.mjs");
const D = drivers(tools);

const VERSION = read(path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json")).version;
const records = path.join(T.stateDir, "records");
const bytes = (file) => fs.readFileSync(file);
const modeOf = (file) => fs.statSync(file).mode & 0o777;
const stateOf = (run) => read(run.state_file);
const copyOf = (run, name = "tracker.json") => path.join(records, run.run_id, name);

async function createBuild(name) {
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir });
  write(path.join(repo, ".spec-ralph", "report.md"), "- run: i-of-an-earlier-build\n");
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan_opts: PLAN });
  return { ...run, repo };
}

async function mergeFirstWave(run) {
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const executor = path.join(T.root, "executor.sh");
  write(executor, "#!/bin/sh\nmkdir -p src && printf done > src/f1.txt\n");
  fs.chmodSync(executor, 0o755);
  const { lane } = await D.iterate(run, "T-1", executor);
  await D.attest(run, lane.lane_id, "T-1");
  return D.merge(run);
}

const abort = (run) => D.call("close_impl_run", { run_id: run.run_id, outcome: "aborted", reason: "stopped" });
const listed = async (run, params) => (await D.call("list_runs", params)).runs.find((row) => row.run_id === run.run_id);

test("P-12.1 a new single-repo build, multi-repo build and review run carry the plugin version", async () => {
  const single = await createBuild("version-single");
  const { ws } = makeWorkspace(T.root, "version-ws", ["api", "web"], { stateDir: T.stateDir });
  const plan = path.join(T.root, "version-multi.plan.md");
  write(plan, planText({ steps: 2, repos: ["api", "web"] }));
  const multi = await createNewRulesBuild(tools, T.root, { name: "version-multi", workspace: ws, plan, plan_opts: { steps: 2 } });
  const review = await D.call("create_run", { name: "version review", lanes: ["codex", "claude"], base_dir: path.join(T.root, "review") });

  assert.match(VERSION, /^\d+\.\d+\.\d+/);
  for (const file of [single.state_file, multi.state_file, review.tracker_file]) assert.equal(read(file).plugin_version, VERSION, file);
});

test("P-12.2 a manifest that gives no version reads as null, also in a server started without one", async () => {
  const manifest = path.join(T.root, "manifest.json");
  assert.equal(pluginVersion(path.join(T.root, "absent.json")), null);
  for (const text of ["not json", "null", "{}", '{"version":7}']) {
    write(manifest, text);
    assert.equal(pluginVersion(manifest), null, text);
  }
  write(manifest, '{"version":"9.8.7"}');
  assert.equal(pluginVersion(manifest), "9.8.7");

  const bare = path.join(T.root, "bare", "review-tracker");
  fs.cpSync(TRACKER_ROOT, bare, { recursive: true, filter: (from) => !["node_modules", "test", "records"].includes(path.basename(from)) });
  fs.symlinkSync(path.join(TRACKER_ROOT, "server", "node_modules"), path.join(bare, "server", "node_modules"));
  const server = await import(pathToFileURL(path.join(bare, "server", "review-tracker.mjs")).href);
  const run = await server.tools.create_run.run({ name: "bare review", lanes: ["codex", "claude"], base_dir: path.join(T.root, "bare-review") });
  assert.equal(read(run.tracker_file).plugin_version, null);
});

test("P-13.1 P-13.4 the private copy equals the run's tracker file after creation, merge and close, and its report after close", async () => {
  const run = await createBuild("copied");
  const sameTracker = () => assert.deepEqual(bytes(copyOf(run)), bytes(run.state_file));

  sameTracker();
  assert.equal(fs.existsSync(copyOf(run, "report.md")), false, "an earlier build's report is not this run's");
  assert.equal((await mergeFirstWave(run)).all_checks_passed, true);
  assert.ok(stateOf(run).waves[0].merge);
  sameTracker();
  const { report } = await abort(run);
  assert.equal(read(copyOf(run)).status, "closed");
  sameTracker();
  assert.deepEqual(bytes(copyOf(run, "report.md")), bytes(report));

  assert.equal(modeOf(path.join(records, run.run_id)), 0o700);
  assert.deepEqual(fs.readdirSync(path.join(records, run.run_id)).sort(), ["report.md", "tracker.json"]);
  for (const name of ["tracker.json", "report.md"]) assert.equal(modeOf(copyOf(run, name)), 0o600, name);
});

test("P-13.2 the record is listed and readable after the repo folder is deleted, also for a build aborted before a lane", async () => {
  const worked = await createBuild("deleted-worked");
  await mergeFirstWave(worked);
  await abort(worked);
  const unstarted = await createBuild("deleted-unstarted");
  await abort(unstarted);
  for (const run of [worked, unstarted]) fs.rmSync(run.repo, { recursive: true, force: true });

  assert.equal(await listed(unstarted), undefined);
  for (const [run, params] of [[worked, {}], [unstarted, { include_hidden: true }]]) {
    const { record_path } = await listed(run, params);
    assert.equal(record_path, copyOf(run));
    assert.equal(read(record_path).run_id, run.run_id);
  }
});

test("P-13.3 a copy that fails adds one event, lets creation, merge and close answer, and leaves an earlier copy", async () => {
  const failures = (run) => stateOf(run).events.filter(({ what }) => /^record copy failed: .*(EISDIR|ENOTDIR|EEXIST)/.test(what)).length;
  const answered = (call) => call.catch((err) => assert.fail(`the call was refused: ${err.message}`));
  const earlier = await createBuild("earlier-copy");
  assert.equal(failures(earlier), 0);
  fs.mkdirSync(copyOf(earlier, "report.md"));
  const beforeClose = bytes(copyOf(earlier));
  const closedEarlier = await answered(abort(earlier));
  assert.equal(closedEarlier.status, "closed");
  assert.equal(stateOf(earlier).status, "closed");
  assert.match(fs.readFileSync(closedEarlier.report, "utf8"), new RegExp(`^- run: ${earlier.run_id}\\b[\\s\\S]*aborted`, "m"));
  assert.deepEqual(bytes(copyOf(earlier)), beforeClose, "a report copy that fails leaves the earlier tracker copy");
  assert.equal(failures(earlier), 1);
  assert.equal(read(copyOf(earlier)).run_id, earlier.run_id);

  const own = [earlier.state_file, closedEarlier.report];
  const ownBytes = own.map(bytes);
  assert.match(keepRecord({ stateDir: T.stateDir, run: stateOf(earlier), report: closedEarlier.report }), /report\.md/);
  assert.deepEqual(own.map(bytes), ownBytes, "a copy that fails leaves the run's own files");

  const kept = bytes(copyOf(earlier));
  const aside = `${records}-aside`;
  fs.renameSync(records, aside);
  write(records, "a file where the records folder belongs");
  try {
    const run = await answered(createBuild("unwritable"));
    assert.equal(run.resumed, false);
    assert.equal(failures(run), 1);
    assert.equal((await answered(mergeFirstWave(run))).all_checks_passed, true);
    assert.equal(failures(run), 2);
    const closed = await answered(abort(run));
    assert.equal(closed.status, "closed");
    assert.equal(failures(run), 3);
    assert.equal(stateOf(run).status, "closed");
    assert.match(fs.readFileSync(closed.report, "utf8"), new RegExp(run.run_id));
    assert.equal((await listed(run, { include_hidden: true })).record_path, undefined);
  } finally {
    fs.rmSync(records);
    fs.renameSync(aside, records);
  }
  assert.deepEqual(bytes(copyOf(earlier)), kept);
});
