// rerun_lane_checks: a lane whose code is done but whose checks were spoiled by infrastructure (4K L-10: the shared test
// MySQL was OOM-killed mid-run, 34 "getaddrinfo for as-spec-mysql failed" errors) reruns its checks on the same head and
// records that result. Refused without a reason, when the head moved, and when the failure reads as the code's own
// (unless accepted, which is recorded). The no-commit rule for an executor that made no commit is untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, planText, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, read, write, git } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-rerun-checks-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, { REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir, REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions") });
const { tools } = await import("../server/review-tracker.mjs");
installFakeDocker(root, { exec: execRules([...claimsOf({ steps: 1 }), "P-1.1"]) });
const D = drivers(tools);
const sh = (command, env = {}) => {
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env: { ...process.env, ...env } });
  assert.equal(ran.status, 0, ran.stderr);
};

test("an infrastructure-spoiled iteration is rerun on its head and recorded with the rerun's checks", async () => {
  const flag = path.join(root, "db-down");
  const probe = path.join(root, "probe.sh");
  write(probe, [
    `if [ -e "${flag}" ]; then`,
    `  echo "1) Tests\\\\Integration\\\\TrailerCutterTest::test_it_cleans_up"`,
    `  echo "PDOException: SQLSTATE[HY000] [2002] php_network_getaddresses: getaddrinfo for as-spec-mysql failed: Name does not resolve"`,
    `  echo "ERRORS!"; exit 2`,
    "fi",
    "test -f src/f1.txt",
  ].join("\n"));
  const plan = path.join(root, "rerun.plan.md");
  write(plan, planText({ steps: 1 }).replace("`test -f src/f1.txt`", `\`sh ${probe}\``));
  const repo = makeRepo(root, "rerun", { stateDir });
  const run = await createNewRulesBuild(tools, root, { name: "rerun", repo, plan });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  fs.writeFileSync(flag, "");
  const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  sh(lane.command, { SPEC_RALPH_EXECUTOR_CMD: "mkdir -p src && echo 1 > src/f1.txt" });
  let s = read(run.state_file);
  let l = s.lanes.find((x) => x.id === lane.lane_id);
  const result = read(path.join(l.out_dir, "result.json"));
  assert.equal(result.all_passed, false, "the spoiled iteration failed its check");
  assert.equal(result.committed, true);

  const call = (extra = {}) => D.call("rerun_lane_checks", { run_id: run.run_id, lane_id: lane.lane_id, reason: "as-spec-mysql was OOM-killed mid-run", ...extra });
  await assert.rejects(async () => D.call("rerun_lane_checks", { run_id: run.run_id, lane_id: lane.lane_id }), /reason must be a non-empty string/);

  // a log that also shows a code failure is refused unless accepted
  const log = result.checks.find((c) => !c.repro).log;
  const original = fs.readFileSync(log, "utf8");
  fs.writeFileSync(log, `${original}\nThere was 1 failure:\n2) Tests\\UnitTest::test_x\nFailed asserting that false is true.\n`);
  await assert.rejects(async () => call(), /code failure line\(s\) besides the connection errors.*Pass accept_unclassified: true/s);
  fs.writeFileSync(log, original);

  // the head moved: refused
  git(l.worktree, "commit", "-q", "--allow-empty", "-m", "moved");
  await assert.rejects(async () => call(), /the head moved/);
  git(l.worktree, "reset", "-q", "--hard", "HEAD~1");

  // the database dies again during the first rerun: a second call replaces it (a pending rerun with no result is refused)
  const first = await call({ by: "Sid" });
  assert.equal(first.rerun, 1);
  await assert.rejects(async () => call(), /rerun 1 pending with no result yet/);
  sh(first.command);
  assert.equal(read(path.join(first.out_dir, "result.json")).all_passed, false, "the first rerun was spoiled too");

  // the database is back: rerun again, run the command, record
  fs.rmSync(flag);
  const rerun = await call({ by: "Sid" });
  assert.equal(rerun.rerun, 2);
  assert.match(rerun.command, /--checks-only/);
  assert.doesNotMatch(rerun.command, /--baseline/);
  assert.ok((await D.call("impl_status", { run_id: run.run_id })).lanes.find((x) => x.id === lane.lane_id).checks_rerun, "impl_status shows the pending rerun");
  await assert.rejects(async () => D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id }), /checks rerun 2 has no result yet/);
  sh(rerun.command);
  const rec = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  s = read(run.state_file);
  l = s.lanes.find((x) => x.id === lane.lane_id);
  assert.equal(l.status, "attesting", JSON.stringify(rec).slice(0, 400));
  const row = l.history.at(-1);
  assert.equal(row.checks_rerun.reason, "as-spec-mysql was OOM-killed mid-run");
  assert.equal(row.checks_rerun.by, "Sid");
  assert.ok(fs.existsSync(path.join(l.out_dir, "result.spoiled-2.json")), "the spoiled result is kept");
  assert.equal(row.checks_rerun.superseded.length, 1, "the spoiled first rerun is listed");
  assert.equal(read(path.join(l.out_dir, "result.json")).committed, true, "the executor's commit facts are kept");
  assert.ok(s.events.some((e) => /checks rerun 2 on .* by Sid: as-spec-mysql was OOM-killed mid-run/.test(e.what ?? e)));
  assert.ok(s.events.some((e) => /checks rerun 2 folded in \(all checks passed\)/.test(e.what ?? e)));
});
