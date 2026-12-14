// AC-10 (model-routing plan, step 9): every decision of a run can be recomputed offline, a tampered record is detected, and the stored
// decision is the record. Run it through `node test/routing-pins.mjs AC-10`. Expected values are the plan's `## Pins` P-10.1 to P-10.8,
// written out here (not read from the code under test). Trackers a test edits are copies in the test's temporary directory.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pinRan } from "./routing-pins.mjs";
import { answersAt, resetRouting, setFake, startHttpServer, startLog, useHttp, validAnswers, validRequest } from "./routing-fixtures.mjs";
import { BIN, read, scripted, setup } from "./routing-ac1011-flow.mjs";

const E = await setup("ac10");
const { F, root } = E;
const router = await import("../server/router.mjs");
let seq = 0;

// sorted-key JSON with no whitespace, written out here (the canonical form the decision's state_sha256 is taken over)
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}` : JSON.stringify(v));
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

// runs bin/routing.mjs as a child process; JSON of stdout when it printed JSON
const cli = (args, env = {}) => {
  const e = { ...process.env, ...env };
  delete e.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", env: e });
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    // not JSON
  }
  return { status: r.status, out, stderr: r.stderr };
};
// a copy of a tracker file with `edit(state)` applied
const copyWith = (file, edit) => {
  const state = read(file);
  edit(state);
  const copy = path.join(root, `copy-${seq++}.json`);
  fs.writeFileSync(copy, JSON.stringify(state));
  return copy;
};
// a hand-built review-run tracker around real decisions
const trackerOf = (decisions, { mode = "live", menu = router.defaultMenu(), ceiling = null } = {}) => {
  const file = path.join(root, `hand-${seq++}.json`);
  fs.writeFileSync(file, JSON.stringify({ tracker_format: E.TRACKER_FORMAT, kind: "review", routing: { mode, menu, ceiling, policy_version: "routing-policy-v1", decisions } }));
  return file;
};
const withDecision = (file, i, edit) => copyWith(file, (s) => edit(s.routing.decisions[i]));

// a live build of one task with two PARTIAL attestations: executor, attester, executor, attester
const fourDecisions = async (label) => {
  const b = await E.build(label, E.plan({ slug: "four", steps: [{ files: "src/a.mjs", check: "test -f README.md" }] }), { routing: "live" });
  await F.route(b, ["T-1"]);
  for (let n = 0; n < 2; n++) {
    const lane = await F.assignIteration(b, "T-1");
    await F.finishIteration(b, lane, `mkdir -p src && printf 'v${n}\\n' > src/a.mjs`);
    F.recordAttest(b, lane, await F.assignAttest(b, lane), "PARTIAL");
  }
  return b;
};

test("P-10.1 every decision of a live build has every key of PD-4, ten facts, a state hash over its state, and the answers and the Jev model and usage of its request", async (t) => {
  resetRouting();
  const server = await startHttpServer(root);
  try {
    server.respond({ model: "jev-test-model-7", usage: { input_tokens: 4242, output_tokens: 17 }, answers: validAnswers() });
    useHttp(server.baseUrl);
    const b = await fourDecisions("p101");
    const ds = F.stateOf(b).routing.decisions;
    assert.ok(ds.length >= 4);
    const KEYS = ["id", "point", "lane", "mode", "state", "state_sha256", "facts", "qset", "jev_model", "answers", "answers_received", "latency_ms", "jev_usage", "policy_version", "trace", "fixed_choice", "routed", "rules_only", "ran"];
    const FACTS = ["changed_lines", "fixed_reason", "iteration", "locked_vendor", "min_tier", "prev_tier", "protected", "replan", "streak", "tests_docs_only"];
    const CHOICE = ["effort", "model", "tier", "vendor"];
    for (const d of ds) {
      for (const k of KEYS) assert.ok(Object.hasOwn(d, k), `${d.id}: key ${k}`);
      assert.deepEqual(Object.keys(d.facts).sort(), FACTS);
      for (const k of ["fixed_choice", "routed", "ran"]) assert.deepEqual(Object.keys(d[k]).sort(), CHOICE, `${d.id}: ${k}`);
      assert.equal(d.state_sha256, sha256(canon(d.state)));
      assert.equal(d.answers.complexity.type, "score");
      assert.equal(d.answers.capability_deserved.type, "score");
      for (const k of ["complexity", "capability_deserved"]) {
        assert.equal(typeof d.answers[k].score, "number");
        assert.equal(typeof d.answers[k].confidence, "number");
        assert.deepEqual(Object.keys(d.answers[k].probabilities).sort(), ["0", "1", "2", "3", "4"]);
      }
      for (const k of ["needs_deep_reasoning", "touches_stakes"]) assert.equal(typeof d.answers[k].noul, "number");
      assert.equal(d.jev_model, "jev-test-model-7");
      assert.deepEqual(d.jev_usage, { input_tokens: 4242, output_tokens: 17 });
    }
  } finally {
    server.stop();
    resetRouting();
  }
  pinRan(t, "P-10.1");
});

test("P-10.2 replay as a child process with the fake and a log file exits 0, every decision agrees, and no request was made", async (t) => {
  const s = await scripted(E);
  resetRouting();
  const log = startLog(root);
  const r = cli(["replay", s.b.run.state_file], { REVIEW_TRACKER_JEV_FAKE: "1", REVIEW_TRACKER_ROUTING_FAKE: JSON.stringify({ complexity: 0, capability: 0 }), REVIEW_TRACKER_ROUTING_FAKE_LOG: log.file });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.out.decisions, 6);
  assert.equal(r.out.agree, r.out.decisions);
  assert.equal(r.out.differ, 0);
  assert.deepEqual(r.out.differing_ids, []);
  assert.ok(!fs.existsSync(log.file), "replay made no request");
  pinRan(t, "P-10.2");
});

test("P-10.3 a tracker copy with one stored routed.tier changed from quick to high: replay exits 1 and names that decision", async (t) => {
  const s = await scripted(E);
  const ds = read(s.b.run.state_file).routing.decisions;
  const i = ds.findIndex((d) => d.routed.tier === "quick");
  assert.ok(i >= 0);
  const copy = withDecision(s.b.run.state_file, i, (d) => (d.routed.tier = "high"));
  const r = cli(["replay", copy]);
  assert.equal(r.status, 1);
  assert.equal(r.out.differ, 1);
  assert.deepEqual(r.out.differing_ids, [ds[i].id]);
  pinRan(t, "P-10.3");
});

test("P-10.4 replay --policy with cut_standard 0.2 exits 0 and counts the three (1, 1) executor decisions that become standard; a floored one is not counted", async (t) => {
  resetRouting();
  const names = ["a", "b", "c", "d", "e"];
  const plan = E.plan({ slug: "cut", steps: names.map((x) => ({ files: `src/${x}.mjs`, check: "test -f README.md" })), protectedPaths: ["src/e.mjs"] });
  const b = await E.build("p104", plan, { routing: "live", max_lanes: 5 });
  await F.route(b, ["T-1", "T-2", "T-3", "T-4", "T-5"]);
  const answered = { "T-1": [1, 1], "T-2": [1, 1], "T-3": [1, 1], "T-4": [0, 0], "T-5": [1, 1] };
  for (const [id, [c, k]] of Object.entries(answered)) {
    setFake({ complexity: c, capability: k });
    await F.assignIteration(b, id);
  }
  const ds = F.decisionsOf(b, "executor");
  assert.deepEqual(ds.map((d) => d.routed.tier), ["quick", "quick", "quick", "quick", "standard"]);
  assert.deepEqual(ds[4].trace.guards.map((g) => g.guard), ["floor"], "the fifth was raised by a floor");
  const policy = path.join(root, "cut-policy.json");
  fs.writeFileSync(policy, JSON.stringify({ cut_standard: 0.2 }));
  const r = cli(["replay", b.run.state_file, "--policy", policy]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.out.decisions, 5);
  assert.equal(r.out.differ, 3);
  assert.deepEqual(r.out.differing_ids, [ds[0].id, ds[1].id, ds[2].id]);
  const tierOf = (id) => r.out.counterfactual.find((c) => c.id === id).counterfactual.routed.tier;
  assert.deepEqual(ds.map((d) => tierOf(d.id)), ["standard", "standard", "standard", "quick", "standard"]);
  pinRan(t, "P-10.4");
});

test("P-10.5 a low-confidence fallback replays in agreement under the stored policy; --policy with confidence_floor 0.1 counts it with the counterfactual tier high", async (t) => {
  const s = await scripted(E);
  const ds = read(s.b.run.state_file).routing.decisions;
  const low = ds.find((d) => d.fallback === "low confidence");
  assert.deepEqual([low.answers.complexity.score, low.answers.capability_deserved.score, low.answers.capability_deserved.confidence], [4, 4, 0.2]);
  assert.equal(cli(["replay", s.b.run.state_file]).out.differ, 0);
  const policy = path.join(root, "floor-policy.json");
  fs.writeFileSync(policy, JSON.stringify({ confidence_floor: 0.1 }));
  const r = cli(["replay", s.b.run.state_file, "--policy", policy]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.out.differ, 1);
  assert.deepEqual(r.out.differing_ids, [low.id]);
  assert.equal(r.out.counterfactual.find((c) => c.id === low.id).counterfactual.routed.tier, "high");
  pinRan(t, "P-10.5");
});

test("P-10.6 a gate run's tracker copy with a fixed closing-gate decision's routed.model changed, or a timeout fallback's ran.effort changed, replays to exit 1 naming it, with no request", async (t) => {
  const s = await scripted(E);
  resetRouting();
  const log = startLog(root);
  const logEnv = { REVIEW_TRACKER_JEV_FAKE: "1", REVIEW_TRACKER_ROUTING_FAKE_LOG: log.file };
  const gateDs = read(s.gateFile).routing.decisions;
  assert.equal(cli(["replay", s.gateFile], logEnv).status, 0, "the stored gate run agrees");
  const i = gateDs.findIndex((d) => d.cycle === 2);
  assert.ok(i >= 0, "closing gate cycle 2 decision exists");
  assert.equal(gateDs[i].fixed, undefined, "closing gate is effort-routed");
  const r = cli(["replay", withDecision(s.gateFile, i, (d) => (d.routed.model = "tampered-model"))], logEnv);
  assert.equal(r.status, 1);
  assert.equal(r.out.differ, 1);
  assert.deepEqual(r.out.differing_ids, [gateDs[i].id]);
  // tampering a fixed gate decision's routed.model is also detected with no request
  const fixedGate = router.decide(validRequest("gate", { facts: { fixed_reason: "missing gate facts" } }));
  const rf = cli(["replay", trackerOf([{ ...fixedGate, routed: { ...fixedGate.routed, model: "tampered-model" } }])], logEnv);
  assert.equal(rf.status, 1);
  assert.equal(rf.out.differ, 1);
  assert.deepEqual(rf.out.differing_ids, [fixedGate.id]);
  // the same for a fallback `timeout`: the build's attester decision whose request timed out
  const own = read(s.b.run.state_file).routing.decisions;
  const j = own.findIndex((d) => d.fallback === "timeout");
  const r2 = cli(["replay", withDecision(s.b.run.state_file, j, (d) => (d.ran.effort = "tampered-effort"))], logEnv);
  assert.equal(r2.status, 1);
  assert.equal(r2.out.differ, 1);
  assert.deepEqual(r2.out.differing_ids, [own[j].id]);
  assert.ok(!fs.existsSync(log.file), "replay made no request");
  pinRan(t, "P-10.6");
});

// a real decision whose request answered `raw` (the fake returns it verbatim as the answers)
const decisionFor = (point, raw, overrides = {}) => {
  resetRouting();
  setFake({ raw_answers: raw });
  const d = router.decide(validRequest(point, overrides));
  resetRouting();
  return d;
};

test("P-10.7 an invalid-answer fallback replays in agreement; a valid answers_received, or a valid low-confidence one, makes replay exit 1 naming it", async (t) => {
  const bad = validAnswers();
  delete bad.complexity.legend;
  const d = decisionFor("executor", bad);
  assert.equal(d.fallback, "invalid answer");
  assert.deepEqual(d.answers_received, bad);
  assert.equal(d.facts.min_tier, null);
  assert.equal(cli(["replay", trackerOf([d])]).status, 0);
  const swapped = (answers) => trackerOf([{ ...d, answers_received: answers }]);
  const r = cli(["replay", swapped(validAnswers())]);
  assert.equal(r.status, 1);
  assert.equal(r.out.differ, 1);
  assert.deepEqual(r.out.differing_ids, [d.id]);
  // a valid answer of low confidence: the recomputed fallback changes while routed and ran stay the fixed settings
  const low = answersAt(2, 2, 0.1, 0, { capability_deserved: { confidence: 0.2 } });
  const r2 = cli(["replay", swapped(low)]);
  assert.equal(r2.status, 1);
  assert.equal(r2.out.differ, 1);
  assert.deepEqual(r2.out.differing_ids, [d.id]);
  assert.deepEqual(router.replayDecision({ ...d, answers_received: low }, router.ROUTING_POLICY, { menu: router.defaultMenu(), ceiling: null }).fallback, "low confidence");
  assert.deepEqual(d.routed, d.fixed_choice);
  assert.deepEqual(d.ran, d.fixed_choice);
  pinRan(t, "P-10.7");
});

test("P-10.8 fixed decisions with a minimum tier, a tampered D7 ran, a caught decision and a custom-menu, ceiling-bound run replay as the plan says", async (t) => {
  const menu = router.defaultMenu();
  // a live plan-review decision fixed `attests F-001` whose minimum tier is high and whose fixed settings are not the high entry
  resetRouting();
  const fixed = router.decide(validRequest("plan_review", { facts: { fixed_reason: "attests F-001", min_tier: "high" } }));
  assert.equal(fixed.fixed, "attests F-001");
  const highEntry = router.effortOf(menu, "codex", fixed.fixed_choice.model, "high");
  assert.notEqual(fixed.fixed_choice.effort, highEntry.effort);
  assert.equal(cli(["replay", trackerOf([fixed])]).status, 0);
  const high = { vendor: "codex", model: highEntry.model, effort: highEntry.effort, tier: "high" };
  const r = cli(["replay", trackerOf([{ ...fixed, ran: high }])]);
  assert.equal(r.status, 1);
  assert.equal(r.out.differ, 1);
  assert.deepEqual(r.out.differing_ids, [fixed.id]);
  // a stored D7 fallback (live attester, timeout, ran at the minimum tier) whose ran was changed to the fixed settings
  setFake({ complexity: 0, capability: 0, delay_ms: 10000 });
  const d7 = router.decide(validRequest("attester", { facts: { min_tier: "high" } }));
  resetRouting();
  assert.equal(d7.fallback, "timeout");
  assert.equal(d7.ran.tier, "high");
  assert.equal(cli(["replay", trackerOf([d7])]).status, 0);
  const r2 = cli(["replay", trackerOf([{ ...d7, ran: { ...d7.fixed_choice } }])]);
  assert.equal(r2.status, 1);
  assert.deepEqual(r2.out.differing_ids, [d7.id]);
  // a stored caught decision replays in agreement (a build whose routing block threw before its facts)
  resetRouting();
  setFake({ complexity: 0, capability: 0, throw_in_block: "before_facts" });
  const cb = await E.build("p108c", E.plan({ slug: "caught", steps: [{ files: "src/a.mjs", check: "test -f README.md" }] }), { routing: "live" });
  await F.route(cb, ["T-1"]);
  await F.assignIteration(cb, "T-1");
  const [caught] = F.decisionsOf(cb, "executor");
  assert.equal(caught.caught, true);
  resetRouting();
  const rc = cli(["replay", cb.run.state_file]);
  assert.equal(rc.status, 0, rc.stderr);
  assert.equal(rc.out.differ, 0);
  // a live build with the custom menu (claude quick haiku/medium) and routing_ceiling standard
  const custom = router.defaultMenu();
  custom.claude.find((e) => e.tier === "quick").effort = "medium";
  const b = await E.build("p108m", E.plan({ slug: "custom", steps: [{ files: "src/a.mjs", check: "test -f README.md" }, { files: "src/b.mjs", check: "test -f NOTES.md" }] }), { routing: "live", routing_menu: custom, routing_ceiling: "standard" });
  await F.route(b, ["T-1", "T-2"]);
  setFake({ complexity: 0, capability: 0 });
  await F.assignIteration(b, "T-1");
  setFake({ complexity: 4, capability: 4 });
  await F.assignIteration(b, "T-2");
  resetRouting();
  const [lo, hi] = F.decisionsOf(b, "executor");
  assert.deepEqual([lo.routed.tier, lo.routed.model, lo.routed.effort], ["quick", null, "medium"]);
  assert.deepEqual([hi.routed.tier, hi.trace.guards.map((g) => g.guard)], ["standard", ["ceiling"]]);
  const rm = cli(["replay", b.run.state_file]);
  assert.equal(rm.status, 0, rm.stderr);
  assert.equal(rm.out.differ, 0);
  const withDefault = copyWith(b.run.state_file, (s) => (s.routing.menu = router.defaultMenu()));
  const rd = cli(["replay", withDefault]);
  assert.equal(rd.status, 1);
  assert.deepEqual(rd.out.differing_ids, [lo.id]);
  pinRan(t, "P-10.8");
});
