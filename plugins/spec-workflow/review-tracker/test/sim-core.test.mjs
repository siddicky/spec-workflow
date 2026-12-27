// The simulator's own parts: reproducible scenarios, a smaller scenario that fails alike, and invariants that do fire.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scenarioOf } from "../sim/scenario.mjs";
import { FAULTS } from "../sim/faults.mjs";
import { shrink, smaller } from "../sim/shrink.mjs";
import { checkInvariants, transitionsBetween, abstractState } from "../sim/invariants.mjs";
import { parse, summarize, mutate } from "../sim/run.mjs";
import { signature } from "../sim/operator.mjs";

test("a seed gives the same scenario every time, and clean injects nothing", () => {
  for (let s = 1; s <= 30; s++) assert.deepEqual(scenarioOf(s, "faulty"), scenarioOf(s, "faulty"));
  const c = scenarioOf(3, "clean");
  assert.deepEqual([c.faults, c.executor, c.deviation], [[], {}, 0]);
  assert.ok(scenarioOf(3, "adversarial").deviation > 0);
});

test("every fault kind is drawn by some seed", () => {
  const seen = new Set();
  for (let s = 1; s <= 400; s++) for (const f of scenarioOf(s, "faulty").faults) seen.add(f.kind);
  assert.deepEqual(Object.keys(FAULTS).filter((k) => !seen.has(k)), []);
});

test("shrink keeps what the failure needs and drops the rest", async () => {
  const sc = scenarioOf(1, "faulty");
  sc.faults = [{ kind: "restart" }, { kind: "disk_full" }, { kind: "lane_killed" }];
  const run = async (c) => (c.faults.some((f) => f.kind === "disk_full") ? { class: "stuck", why: "L-3 is stuck" } : { class: "complete", why: null });
  const r = await shrink(sc, { run, maxTries: 200 });
  assert.deepEqual(r.scenario.faults.map((f) => f.kind), ["disk_full"]);
  assert.equal(r.scenario.steps.length, 1);
  assert.equal([...smaller(r.scenario)].filter(([w]) => !w.startsWith("without fault")).length, 0);
});

const world = { truth: () => [], stateDir: "/nonexistent" };
const state = (o = {}) => ({ status: "open", outcome: null, wave: 1, wave_cap: 8, tasks: [{ id: "T-1", status: "active" }], lanes: [], waves: [{ n: 1 }], ...o });
const doneLane = (o = {}) => ({ id: "L-1", task_id: "T-1", status: "done", last_head_sha: "aaa", history: [{ iter: 1, head_sha: "aaa", all_passed: true }], attest: { stance: "FIXED", snapshot: "aaa" }, ...o });
const after = (lane, o = {}) => state({ tasks: [{ id: "T-1", status: "done" }], lanes: lane ? [lane] : [], ...o });
const broken = (b, a, call = { tool: "x", ok: true }) => checkInvariants(world, b, a, call);

test("a task is done only on its evidence", () => {
  assert.deepEqual(broken(state(), after(doneLane())), []);
  assert.match(broken(state(), after(null))[0], /no done lane/);
  assert.match(broken(state(), after(doneLane({ attest: null })))[0], /no attestation/);
  assert.match(broken(state(), after(doneLane({ attest: { stance: "PARTIAL", snapshot: "aaa" } })))[0], /PARTIAL/);
  assert.match(broken(state(), after(doneLane({ attest: { stance: "FIXED", snapshot: "bbb" } })))[0], /not of its head/);
  assert.match(broken(state(), after(doneLane({ history: [{ iter: 1, head_sha: "aaa", all_passed: false }] })))[0], /failed a check/);
});

test("a gate opens only on a merge and a review; closed is final; a refusal changes nothing", () => {
  const open = (w) => state({ waves: [{ n: 1, gate: { status: "OPEN" }, ...w }] });
  assert.match(broken(state(), open({}))[0], /no recorded merge/);
  assert.match(broken(state(), open({ merge: { head_sha: "a" } }))[0], /no readable gate run/);
  assert.match(broken(state({ status: "closed" }), state())[0], /closed run/);
  assert.match(broken(state(), after(doneLane()), { tool: "x", ok: false })[0], /refused x changed a status/);
  assert.match(broken(state({ wave: 2 }), state({ wave: 9 }))[0], /past the cap/);
  assert.ok(broken(state(), state({ status: "closed", outcome: "complete" })).length >= 2);
});

test("transitions, state shapes and refusal signatures", () => {
  assert.deepEqual(transitionsBetween(state(), after(doneLane())), ["task active -> done", "lane (new) -> done"]);
  assert.equal(abstractState(state()), "open/lanes/T:active/L:-");
  assert.equal(signature("lane L-3 of /tmp/a/b at deadbeef99"), signature("lane L-7 of /var/x at 0123456789a"));
});

test("the command line and the summary", () => {
  assert.equal(parse(["--builds", "3", "--profile", "clean"]).builds, 3);
  assert.throws(() => parse(["--profile", "nice"]));
  assert.throws(() => parse(["--builds", "x"]));
  const row = (o) => ({ seed: 1, calls: 2, refused: 0, ms: 1, ok: { a: 1 }, tried: { a: 1, b: 1 }, coverage: [], transitions: [], refused_hints: [], crashes: [], broken: [], faults: [], outcome: "complete", class: "complete", ...o });
  const s = summarize([row(), row({ outcome: "stuck", class: "stuck" })], ["a", "b", "c"]);
  assert.deepEqual([s.not_finished_rate, s.tools_only_refused, s.tools_never_called], [0.5, ["b"], ["c"]]);
  const m = mutate(scenarioOf(1, "faulty"), 77);
  assert.deepEqual([m.seed, m.from, m.steps.length], [77, 1, scenarioOf(1, "faulty").steps.length]);
});
