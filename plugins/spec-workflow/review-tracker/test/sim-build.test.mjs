// Whole simulated builds against the real tracker: one clean, one with a worker that fails and faults that strike.
import { test } from "node:test";
import assert from "node:assert/strict";
import { simulate, scenarioOf } from "../sim/build.mjs";

const plain = () => ({ ...scenarioOf(1, "clean"), steps: [{ n: 1, deps: [], repo: null, kind: "static", claim: "auto", noAc: false }], verification: ["suite"], remote: false });
const sound = (r) => assert.deepEqual([r.outcome, r.broken, r.crashes], ["complete", [], []], JSON.stringify([r.why, r.trace.slice(-5)]));

test("a clean build completes with no refused call", async () => {
  const r = await simulate(plain());
  sound(r);
  assert.equal(r.refused, 0);
});

test("a partial executor, a dead container start and a restart are recovered from", async () => {
  const r = await simulate({ ...plain(), executor: { "T-1": ["partial"] }, faults: [
    { kind: "container_start", on: "record_wave_merge", nth: 1, times: 1 }, { kind: "restart", on: "record_lane_attest", nth: 1, times: 1 }] });
  sound(r);
  assert.equal(r.restarts, 1);
  assert.deepEqual(r.struck, { "docker-up": 1 });
  assert.ok(r.ok.assign_lane_iteration >= 2);
});
