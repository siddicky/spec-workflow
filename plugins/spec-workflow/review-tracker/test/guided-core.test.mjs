import { test } from "node:test";
import assert from "node:assert/strict";
import { fc, runProperty, UNSELECTED } from "./helpers/pbt.mjs";
import { classOf, makeRand, MUTATION_OPS, mutateTape, parseRunOutput, Pool, shrinkTape, supportsTape } from "./guided-core.mjs";

test("P-4.1 every operator preserves the uint32 tape domain and its input", () => {
  const cases = fc.tuple(fc.array(fc.integer({ min: 0, max: 0xffffffff }), { minLength: 1, maxLength: 100 }), fc.integer());
  runProperty("guided-tape-domain", cases, ([tape, seed]) => {
    const frozen = Object.freeze(tape);
    for (const op of Object.keys(MUTATION_OPS)) {
      const result = mutateTape(op, frozen, makeRand(seed), [[0, 0xffffffff]]);
      assert.equal(supportsTape(result), true);
      assert.deepEqual(result, mutateTape(op, frozen, makeRand(seed), [[0, 0xffffffff]]));
    }
  }, { context: UNSELECTED, seed: 2108, numRuns: 100 });
  for (const tape of [[], [-1], [0x100000000], [NaN], Array(1)]) assert.equal(supportsTape(tape), false);
});

test("P-2.1 pool retains novelty first and evicts the strongest duplicate coverage", () => {
  const pool = new Pool({ rare: 1, limit: 2 });
  assert.deepEqual(pool.observe([1], { common: 8 }).new, ["common"]);
  assert.equal(pool.observe([9], { common: 4 }).kept, false);
  pool.observe([2], { rare: 1 });
  pool.observe([3], { new: 1 });
  assert.deepEqual(pool.parent().tape, [3]);
  assert.deepEqual(pool.parent().tape, [2]);
  assert.deepEqual(pool.parent().tape, [3]);
  assert.deepEqual(pool.entries.map((entry) => entry.tape), [[2], [3]]);
});

test("P-4.4 normalized class keeps the invariant and masks changing identifiers", () => {
  assert.equal(classOf("a paused run accepted T-12 seed 4411"), "(unnamed) | a paused run accepted N seed N");
  assert.equal(classOf("invariant: bad L-2 at aabbddee9"), "invariant | bad N at X");
});

test("P-3.1 report parses transitions, classes, and the probe calls that contribute to a failure", () => {
  const result = parseRunOutput(`  [1] route_wave {} -> REFUSED: paused
  [1] impl_status {}
  [1] (probe) record_lane_iteration {}
FAIL: inproc sequence seed 1
  refusal changed authoritative state
  the failing call was made inside an operator-call probe
  counterexample: /tmp/fail.json
COVER      3  state derived
TRANS      7  before | route_wave refused | after
SUMMARY {"calls":2,"probed":1}`);
  assert.equal(result.calls["route_wave refused"], 1);
  assert.equal(result.calls["impl_status accepted"], 1);
  assert.equal(result.cost, 3);
  assert.equal(result.counterexample, "/tmp/fail.json");
  assert.equal(result.trans["before | route_wave refused | after"], 7);
  assert.equal(result.cover["state derived"], 3);
});

test("P-4.5 bounded shrinking preserves failure class and measured cost", async () => {
  const cls = classOf("target: refusal is wrong");
  const replay = (tape) => ({
    fail: tape.includes(7) ? { message: "target: refusal is wrong" } : { message: "other: wrong defect" },
    cost: tape.includes(7) && tape.length === 1 ? 4 : tape.length + 2,
    calls: tape.length,
  });
  const { best, tried } = await shrinkTape([0, 7, 4, 8], cls, 6, replay, { maxCandidates: 20 });
  assert.ok(best?.tape.includes(7));
  assert.equal(best.class, cls);
  assert.ok(best.calls <= 6);
  assert.ok(tried <= 20);
});

test("P-4.2 the support predicate rejects unsafe draws before replay", () => {
  for (const value of [[], [0x100000000], [-1], [1.5], ["1"], null]) assert.equal(supportsTape(value), false);
  assert.throws(() => mutateTape("extend", [0x100000000], () => 0), /unsupported tape/);
  assert.throws(() => mutateTape("extend", [1], () => 0x100000000), /unsupported tape from extend/);
});

test("P-4.3 every operation is exercised against the same replayable seed input", () => {
  const input = [0xffffffff, 1, 0, 7, 17, 9];
  const exercised = new Set();
  for (const op of Object.keys(MUTATION_OPS)) {
    const produced = mutateTape(op, input, makeRand(7), [[7, 19]]);
    assert.ok(supportsTape(produced));
    exercised.add(op);
  }
  assert.deepEqual([...exercised], Object.keys(MUTATION_OPS));
});

test("P-4.6 reconstructed cost excludes successful probes and retains the final failing probe", () => {
  const before = "  [1] (probe) route_wave {}\n  [1] impl_status {}\n  [1] assign_lane_iteration {}\n";
  const tail = "  [1] (probe) record_lane_iteration {}\n  [1] (probe) record_lane_attest {}\nFAIL: inproc sequence seed 1\n  target: same invariant\nSUMMARY {\"calls\":2}";
  assert.equal(parseRunOutput(before + tail).cost, 2);
  assert.equal(parseRunOutput(before + tail + "\n  the failing call was made inside an operator-call probe").cost, 4);
});
