// The calibration of routing-policy-v2 on a pinned input: four tracker snapshots (test/corpus/routing-calibration) taken on
// 2026-12-05 from the two builds that ran live with routing-policy-v1 (osa-hash-mvp and preflight-lifecycle: each build's
// tracker and its gate run's). The snapshots keep each decision's answers, facts, trace and digest, with the `state` text removed.
// The live trackers keep growing; nothing here reads them.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ROUTING_POLICY_V1, ROUTING_POLICY_V2 } from "../server/router.mjs";
import { derivePolicyV2, floor05, isFirstIteration, nearestRank, round05 } from "../server/routing-derive.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "..", "bin", "routing.mjs");
const CORPUS = path.join(HERE, "corpus", "routing-calibration");
const SNAPSHOTS = ["osa-impl", "osa-gate", "preflight-impl", "preflight-gate"].map((n) => path.join(CORPUS, `${n}.json`));
const snapshot = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const decisions = () => SNAPSHOTS.flatMap((f) => snapshot(f).routing.decisions);
const cli = (...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { status: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
};

test("the rounding and rank helpers: nearest rank, down to 0.05, nearest 0.05 with a tie going down", () => {
  assert.equal(nearestRank([5, 1, 3, 2, 4], 0.67), 4); // rank ceil(0.67 * 5) = 4
  assert.equal(nearestRank([1, 2, 3, 4], 0.75), 3);
  assert.equal(nearestRank([], 0.5), null);
  assert.equal(floor05(0.912), 0.9);
  assert.equal(floor05(0.9), 0.9, "a value on the grid stays");
  assert.equal(floor05(0.949999), 0.9);
  assert.equal(round05(0.92), 0.9);
  assert.equal(round05(0.93), 0.95);
  assert.equal(round05(0.925), 0.9, "a tie goes to the lower value");
  assert.equal(round05(0.875), 0.85);
});

test("first iteration means iteration 1 for an executor or attester and cycle 1 for a gate or review lane", () => {
  assert.equal(isFirstIteration({ point: "executor", iteration: 1 }), true);
  assert.equal(isFirstIteration({ point: "attester", iteration: 2 }), false);
  assert.equal(isFirstIteration({ point: "gate", cycle: 1 }), true);
  assert.equal(isFirstIteration({ point: "gate", cycle: 3 }), false);
  assert.equal(isFirstIteration({ point: "plan_review", cycle: 1 }), true);
  assert.equal(isFirstIteration({ point: "executor" }), false);
});

test("the snapshots carry no step text, and every decision still agrees with its own replay under v1", () => {
  for (const file of SNAPSHOTS) for (const d of snapshot(file).routing.decisions) {
    assert.equal(d.state, null, `${path.basename(file)} ${d.id}`);
    assert.ok(d.fixed || d.state_sha256 === null || /^[0-9a-f]{64}$/.test(d.state_sha256), "the digest of the removed state is kept");
    assert.equal(d.policy_version, "routing-policy-v1");
  }
  const r = cli("replay", ...SNAPSHOTS);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual({ ...r.json(), differing_ids: undefined }, { decisions: 95, agree: 95, differ: 0, differing_ids: undefined });
});

test("the rule on the pinned snapshot gives the constants routing-policy-v2 ships with", () => {
  const derived = derivePolicyV2(decisions());
  assert.equal(derived.population, 19, "first-iteration executor decisions with an answer");
  assert.equal(derived.nudge_at, ROUTING_POLICY_V2.nudge_at);
  assert.equal(derived.cut_high, ROUTING_POLICY_V2.cut_high);
  assert.equal(derived.cut_standard, ROUTING_POLICY_V2.cut_standard);
  assert.equal(derived.cut_standard, ROUTING_POLICY_V1.cut_standard, "quick would not exceed 10%, so the cut stays");
  assert.deepEqual(derived.first_iteration_executors, { quick: 0, standard: 11, high: 8 });
  // what v2 holds from v1, the weights and the nudge size and the rest of the floors
  for (const k of ["w_complexity", "w_capability", "nudge", "confidence_floor", "timeout_ms"]) assert.equal(ROUTING_POLICY_V2[k], ROUTING_POLICY_V1[k], k);
  assert.equal(ROUTING_POLICY_V2.stakes_floor, ROUTING_POLICY_V1.stakes_floor);
});

test("the CLI's derive prints the same numbers, and refuses a snapshot with nothing to derive from", () => {
  const r = cli("derive", ...SNAPSHOTS);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.json(), derivePolicyV2(decisions()));
  const gate = cli("derive", path.join(CORPUS, "osa-gate.json"));
  assert.equal(gate.status, 2);
  assert.match(gate.err, /nothing to derive from/);
});

test("quick above 10% moves cut_standard down to the cheapest tenth; at or under 10% it stays", () => {
  const mk = (score, noul = 0.1) => ({ point: "executor", iteration: 1, answers: { complexity: { score }, capability_deserved: { score }, needs_deep_reasoning: { noul } } });
  // ten first-iteration executors, scores 0 to 3.6; the nudge applies to all (nudge_at is the 75th percentile of a constant 0.1)
  // demands 0.10, 0.20, 0.30 ...: two of ten are under v1's 0.30
  const spread = [0, 0.4, 0.8, 1.2, 1.6, 2, 2.4, 2.8, 3.2, 3.6].map((x) => mk(x));
  const d = derivePolicyV2(spread);
  assert.equal(d.nudge_at, 0.1);
  assert.equal(d.cut_standard, 0.1, "the 10th percentile of the demands, down to 0.05: no demand is below it, so no quick");
  assert.equal(d.first_iteration_executors.quick, 0);
  // one in ten under 0.30 is not over 10%: the cut stays at v1's
  const mostly = [0, 0.8, 1.2, 1.6, 2, 2.4, 2.8, 3.2, 3.6, 3.9].map((x) => mk(x));
  assert.equal(derivePolicyV2(mostly).cut_standard, ROUTING_POLICY_V1.cut_standard);
  assert.equal(derivePolicyV2(mostly).first_iteration_executors.quick, 1);
});

// ---- the replay summary on the pinned snapshot: first iteration, per point
const summary = (...extra) => {
  const r = cli("replay", ...SNAPSHOTS, "--first-iteration", "--summary", ...extra);
  assert.equal(r.status, 0, r.err);
  return r.json();
};
const tiers = (row) => ({ quick: row.quick, standard: row.standard, high: row.high, fallback: row.fallback, fixed: row.fixed });

test("replay --first-iteration --summary under v1 reproduces what the runs recorded: nearly everything high", () => {
  const out = summary("--policy-version", "routing-policy-v1");
  assert.equal(out.decisions, 40);
  assert.equal(out.differ, 0);
  assert.equal(out.summary.policy, "routing-policy-v1");
  assert.equal(out.summary.first_iteration, true);
  const by = out.summary.by_point;
  assert.deepEqual(tiers(by.executor.replayed), { quick: 0, standard: 2, high: 17, fallback: 0, fixed: 0 });
  assert.deepEqual(tiers(by.attester.replayed), { quick: 0, standard: 0, high: 17, fallback: 0, fixed: 0 });
  assert.deepEqual(tiers(by.gate.replayed), { quick: 0, standard: 0, high: 4, fallback: 0, fixed: 0 });
  for (const p of ["executor", "attester", "gate"]) assert.deepEqual(by[p].recorded, by[p].replayed, `${p}: what v1 replays to is what was recorded`);
});

test("replay --first-iteration --summary under v2 shows what v2 would have routed, with the recorded tiers beside it", () => {
  const out = summary("--policy-version", "routing-policy-v2");
  assert.equal(out.decisions, 40);
  assert.equal(out.summary.policy, "routing-policy-v2");
  const by = out.summary.by_point;
  assert.deepEqual(tiers(by.executor.replayed), { quick: 0, standard: 10, high: 9, fallback: 0, fixed: 0 });
  assert.deepEqual(tiers(by.attester.replayed), { quick: 0, standard: 0, high: 17, fallback: 0, fixed: 0 }, "v2 keeps v1's stakes floor here, so every attester is still floored to high");
  assert.deepEqual(tiers(by.gate.replayed), { quick: 0, standard: 4, high: 0, fallback: 0, fixed: 0 });
  assert.deepEqual(tiers(by.executor.recorded), { quick: 0, standard: 2, high: 17, fallback: 0, fixed: 0 }, "the recorded side does not move with the policy");
  assert.ok(out.differ > 0, "a counterfactual differs from what was recorded");
});

test("replay with no filter replays every decision under its own version, and exits 0 only when all agree", () => {
  const all = cli("replay", ...SNAPSHOTS, "--summary");
  assert.equal(all.status, 0);
  assert.equal(all.json().decisions, 95);
  assert.equal(all.json().summary.policy, "the policy each decision names");
  const first = cli("replay", ...SNAPSHOTS, "--first-iteration");
  assert.equal(first.json().decisions, 40);
});

test("replay refuses an unknown version, and --policy with --policy-version", () => {
  const bad = cli("replay", SNAPSHOTS[0], "--policy-version", "routing-policy-v9");
  assert.equal(bad.status, 2);
  assert.match(bad.err, /unknown policy version routing-policy-v9/);
  assert.equal(cli("replay", SNAPSHOTS[0], "--policy-version", "routing-policy-v2", "--policy", "x.json").status, 2);
});

test("snapshot keeps the routing section and removes each decision's state text", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-snap-"));
  try {
    const file = path.join(dir, "tracker.json");
    const d = { id: "d-1", point: "executor", iteration: 1, state: { step: "SECRET STEP TEXT" }, state_sha256: "a".repeat(64), answers: null };
    fs.writeFileSync(file, JSON.stringify({ tracker_format: 1, server_version: "x", kind: "implement", run_id: "i-1", plan_path: "/private/plan.md", tasks: [{ title: "SECRET" }], routing: { mode: "live", menu: null, ceiling: null, policy_version: "routing-policy-v1", decisions: [d] } }));
    const r = cli("snapshot", file);
    assert.equal(r.status, 0, r.err);
    assert.doesNotMatch(r.out, /SECRET|private/);
    const out = r.json();
    assert.deepEqual(Object.keys(out), ["tracker_format", "server_version", "kind", "run_id", "routing"]);
    assert.equal(out.routing.decisions[0].state, null);
    assert.equal(out.routing.decisions[0].state_sha256, "a".repeat(64));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
