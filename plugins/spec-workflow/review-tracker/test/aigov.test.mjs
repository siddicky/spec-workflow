// aigov.mjs: the tracker's opt-in reports to AIGov Core, against a fake service (test/helpers/aigov.mjs).
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, write, read, git, refused } from "./helpers/realign.mjs";
import { startFakeAigov, envFor, stateFor, commitOf, KEY } from "./helpers/aigov.mjs";
import { keyPair, ON } from "./helpers/aigov-attest.mjs";
import { attestedRun } from "../server/attested-runner.mjs";
import * as AG from "../server/aigov.mjs";

const env = setupTestEnv("rt-aigov-");
const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
installFakeDocker(env.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(claimsOf({ steps: 1 })) });

let fake;
const AIGOV_VARS = ["REVIEW_TRACKER_AIGOV", "REVIEW_TRACKER_AIGOV_URL", "REVIEW_TRACKER_AIGOV_API_KEY", "REVIEW_TRACKER_AIGOV_TIMEOUT_MS", "REVIEW_TRACKER_AIGOV_REVIEWER", ...Object.keys(ON), "REVIEW_TRACKER_AIGOV_ATTEST_PUBLIC_KEY", "REVIEW_TRACKER_AIGOV_ATTEST_DIR", "REVIEW_TRACKER_AIGOV_TEST_COMMAND", "REVIEW_TRACKER_AIGOV_TARGET_BRANCH"];
const saved = Object.fromEntries(AIGOV_VARS.map((k) => [k, process.env[k]]));
before(async () => {
  for (const k of AIGOV_VARS) delete process.env[k];
  fake = await startFakeAigov();
  Object.assign(process.env, envFor(fake.url));
});
after(async () => {
  await fake.close();
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  env.cleanup();
});

const ask = (s, commit, e = envFor(fake.url)) => AG.askPromotion(s, { taskId: "T-1", commit, laneId: "L-1" }, e);

describe("aigov.mjs", () => {
  test("honest receipts for one commit are VALID, and nothing claims a human", async () => {
    const s = stateFor({ runId: "i-honest" });
    const answer = await ask(s, commitOf("a"));
    assert.equal(answer.allowed, true, JSON.stringify(answer));
    assert.equal(answer.summary.verdict, "VALID");
    const events = fake.runs.get(AG.aigovRunId("i-honest", "T-1", commitOf("a")));
    assert.deepEqual(events.map((e) => e.event_type), ["ai_discovery_reported", "evaluation_reported", "risk_reviewed", "human_approved", "model_promoted"]);
    assert.equal(events[2].payload.reviewer, "ai-reviewer:codex");
    assert.match(events[3].payload.approver, /NOT a human/);
    assert.equal(events[1].payload.receipt_sha256, "0".repeat(64));
    assert.equal(events[1].payload.commit, commitOf("a"));
  });

  test("tests on commit A and a review of commit B are refused", async () => {
    const s = stateFor({ runId: "i-stale", tested: commitOf("a"), reviewed: commitOf("b") });
    const answer = await ask(s, commitOf("b"));
    assert.equal(answer.allowed, false);
    assert.match(answer.refusal, /evaluation_reported/);
  });

  test("a receipt that lies about its commit is NOT caught (the known gap)", async () => {
    // tests really ran on A; the receipt says B. Nothing the service receives can tell, so it answers VALID for B.
    const s = stateFor({ runId: "i-lie", tested: commitOf("b"), reviewed: commitOf("b") });
    assert.equal((await ask(s, commitOf("b"))).allowed, true);
  });

  test("a failed receipt is not VALID", async () => {
    const answer = await ask(stateFor({ runId: "i-failed", passed: false }), commitOf("a"));
    assert.equal(answer.allowed, false);
  });

  test("sending again is the same request: nothing is recorded twice", async () => {
    const s = stateFor({ runId: "i-retry" });
    await ask(s, commitOf("a"));
    const count = fake.runs.get(AG.aigovRunId("i-retry", "T-1", commitOf("a"))).length;
    const lost = structuredClone(s);
    lost.aigov.sent = {}; // the answers were lost before the state was saved
    const again = await ask(lost, commitOf("a"));
    assert.equal(again.allowed, true, JSON.stringify(again));
    assert.equal(fake.runs.get(AG.aigovRunId("i-retry", "T-1", commitOf("a"))).length, count);
  });

  test("an unreachable service refuses, and the answer holds no key", async () => {
    const s = stateFor({ runId: "i-down" });
    const lanes = [{ id: "L-1", task_id: "T-1", commit: commitOf("a") }];
    const down = envFor("http://127.0.0.1:1");
    assert.match((await AG.mergeGate(s, lanes, down)).refusal, /unreachable/);
    assert.equal((await AG.mergeGate(stateFor({ mode: "observe", runId: "i-down2" }), lanes, down)).refusal, null);
    assert.equal(JSON.stringify(s.aigov).includes(KEY), false);
  });

  test("the environment can only make the mode stricter", () => {
    assert.deepEqual(AG.runFields({}, {}), {});
    assert.deepEqual(AG.runFields({ aigov: "off" }, {}), {});
    assert.equal(AG.runFields({ aigov: "off" }, { REVIEW_TRACKER_AIGOV: "enforce" }).aigov.mode, "enforce");
    assert.equal(AG.runFields({ aigov: "enforce" }, { REVIEW_TRACKER_AIGOV: "observe" }).aigov.mode, "enforce");
    assert.throws(() => AG.runFields({}, { REVIEW_TRACKER_AIGOV: "on" }), /must be one of/);
  });
});

// ---------- through the tracker: real lane-iter, real merge ----------
const executor = () => {
  const script = path.join(env.root, `exec-${Math.random().toString(36).slice(2)}.sh`);
  write(script, "#!/bin/sh\nmkdir -p src\nprintf created > src/f1.txt\ngit add src/f1.txt\ngit -c commit.gpgsign=false commit -qm work\n");
  fs.chmodSync(script, 0o755);
  return script;
};
const build = async (name, mode) => {
  const repo = makeRepo(env.root, name, { stateDir: env.stateDir });
  const run = await createNewRulesBuild(tools, env.root, { name, repo, plan_opts: { steps: 1 }, params: mode ? { aigov: mode } : {} });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  return { repo, run };
};
const attested = async (run) => {
  const { lane, rec } = await D.iterate(run, "T-1", executor());
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  await D.attest(run, lane.lane_id, "T-1", "FIXED");
  return lane;
};

describe("aigov through the tracker", () => {
  test("off (default): nothing is sent and the state holds no aigov key", async () => {
    const sent = fake.requests.length;
    const { run } = await build("ag-off");
    await attested(run);
    const assigned = D.call("assign_wave_merge", { run_id: run.run_id });
    assert.equal(typeof assigned.then, "undefined", "an off run's assign_wave_merge stays synchronous");
    assert.equal(fake.requests.length, sent);
    assert.equal("aigov" in read(run.state_file), false);
    assert.equal(JSON.parse(fs.readFileSync(assigned.manifest_file, "utf8")).lanes[0].sha, undefined);
  });

  test("enforce: receipts are reported, the merge is VALID and pinned to the asked commit", async () => {
    const { run } = await build("ag-enforce", "enforce");
    await attested(run);
    const assigned = await D.call("assign_wave_merge", { run_id: run.run_id });
    const s = read(run.state_file);
    const lane = s.lanes[0];
    assert.equal(s.aigov.gates.at(-1).summary.verdict, "VALID", JSON.stringify(s.aigov.gates));
    assert.equal(s.aigov.gates.at(-1).commit, lane.last_head_sha);
    assert.equal(JSON.parse(fs.readFileSync(assigned.manifest_file, "utf8")).lanes[0].sha, lane.last_head_sha);
    const receipt = fake.runs.get(AG.aigovRunId(run.run_id, "T-1", lane.last_head_sha)).find((e) => e.event_type === "evaluation_reported");
    assert.ok(receipt.payload.checks.length >= 1, "the checks come from the recorded result.json");
    assert.equal(receipt.payload.receipt_sha256, lane.history[0].result_sha256);
    assert.equal(fs.readFileSync(run.state_file, "utf8").includes(KEY), false);
    // the merge itself, with the pinned sha
    D.runShellAsync && await D.runShellAsync(assigned.command);
    const merged = await D.call("record_wave_merge", { run_id: run.run_id });
    assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
  });

  test("enforce: an unreachable service refuses the merge and leaves no assignment", async () => {
    const { run } = await build("ag-down", "enforce");
    process.env.REVIEW_TRACKER_AIGOV_URL = "http://127.0.0.1:1";
    try {
      const { lane, rec } = await D.iterate(run, "T-1", executor());
      assert.equal(rec.lane_status, "attesting", "a report that fails never fails the record");
      assert.match(JSON.stringify(rec.aigov_unsent), /unreachable/);
      await D.attest(run, lane.lane_id, "T-1", "FIXED");
      assert.match(await refused(D.call("assign_wave_merge", { run_id: run.run_id })), /AIGov \(enforce\) refuses.*unreachable/s);
      const s = read(run.state_file);
      assert.equal(s.waves.at(-1).merge_assigned, undefined);
      assert.equal(s.aigov.gates.at(-1).allowed, false);
    } finally {
      process.env.REVIEW_TRACKER_AIGOV_URL = fake.url;
    }
    // the service is back: what was not delivered goes now, and the same merge is allowed
    const assigned = await D.call("assign_wave_merge", { run_id: run.run_id });
    assert.ok(assigned.command);
  });

  test("observe: an unreachable service is recorded and does not block", async () => {
    const { run } = await build("ag-observe", "observe");
    process.env.REVIEW_TRACKER_AIGOV_URL = "http://127.0.0.1:1";
    try {
      await attested(run);
      const assigned = await D.call("assign_wave_merge", { run_id: run.run_id });
      assert.equal(JSON.parse(fs.readFileSync(assigned.manifest_file, "utf8")).lanes[0].sha, undefined);
      assert.equal(read(run.state_file).aigov.gates.at(-1).allowed, false);
    } finally {
      process.env.REVIEW_TRACKER_AIGOV_URL = fake.url;
    }
  });

  test("enforce: a lane branch that moved after its tests is refused, by the tracker and by the service", async () => {
    const { repo, run } = await build("ag-moved", "enforce");
    await attested(run);
    const lane = read(run.state_file).lanes[0];
    git(lane.worktree, "commit", "--allow-empty", "-qm", "after the tests");
    const tip = git(repo, "rev-parse", lane.branch);
    assert.match(await refused(Promise.resolve().then(() => D.call("assign_wave_merge", { run_id: run.run_id }))), /moved since their recorded head/);
    const s = read(run.state_file);
    const answer = await AG.askPromotion(s, { taskId: "T-1", commit: tip, laneId: lane.id });
    assert.equal(answer.allowed, false);
    assert.match(answer.refusal, /evaluation_reported/);
  });

  test("enforce, attested and current base required: a signed run of the lane's head merges; a moved target does not", async () => {
    const keys = keyPair(env.root, "attest");
    const dir = path.join(env.root, "receipts");
    const command = "test -f src/f1.txt";
    const settings = { ...ON, REVIEW_TRACKER_AIGOV_ATTEST_PUBLIC_KEY: keys.pub, REVIEW_TRACKER_AIGOV_ATTEST_DIR: dir, REVIEW_TRACKER_AIGOV_TEST_COMMAND: command };
    Object.assign(process.env, settings);
    try {
      const { repo, run } = await build("ag-attested", "enforce");
      await attested(run);
      const state = read(run.state_file);
      const [lane] = state.lanes;
      assert.deepEqual(state.aigov.require, { attested: true, base: true });
      assert.match(await refused(D.call("assign_wave_merge", { run_id: run.run_id })), /no readable attested receipt/);
      await attestedRun({ repo, commit: lane.last_head_sha, command, runId: run.run_id, taskId: "T-1", keyFile: keys.key, outDir: dir });

      const target = state.integration_branch;
      const was = git(repo, "rev-parse", target);
      git(repo, "update-ref", `refs/heads/${target}`, git(repo, "commit-tree", "-p", was, "-m", "moved", `${was}^{tree}`));
      assert.match(await refused(D.call("assign_wave_merge", { run_id: run.run_id })), /target branch .* moved/);
      git(repo, "update-ref", `refs/heads/${target}`, was);

      const assigned = await D.call("assign_wave_merge", { run_id: run.run_id });
      assert.ok(assigned.command);
      const gate = read(run.state_file).aigov.gates.at(-1);
      assert.equal(gate.summary.verdict, "VALID", JSON.stringify(gate));
    } finally {
      for (const k of Object.keys(settings)) delete process.env[k];
    }
  });
});
