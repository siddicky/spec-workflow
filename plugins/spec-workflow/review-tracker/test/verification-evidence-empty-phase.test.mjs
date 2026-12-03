import { test } from "node:test";
import assert from "node:assert/strict";
import { runEvidence } from "../server/verification-evidence.mjs";
import { fixtureManifest } from "./helpers/verification-map-fixture.mjs";

// F-003: a read-only feature (side_effects.none) declares only visible steps, all in the "after" phase.
function readOnlyFeature() {
  const feature = structuredClone(fixtureManifest().features[0]);
  feature.evidence = feature.evidence.filter((s) => s.kind === "visible" && s.phase === "after");
  feature.side_effects = { none: "read-only feature" };
  return feature;
}

const base = (feature, phase, store) => ({
  stateDir: "/nonexistent", repo: process.cwd(), executionId: "i-test",
  deployment: { deployment_id: "0123456789abcdef0123456789abcdef" }, feature, phase, store, bundleDir: "/nonexistent",
});

test("F-003 the empty before phase of a read-only feature is ok and calls the store zero times", async () => {
  const calls = [];
  const store = { check: async (...args) => { calls.push(args); throw new Error("no step should run"); } };
  const result = await runEvidence(base(readOnlyFeature(), "before", store));
  assert.equal(result.ok, true);
  assert.deepEqual(result.steps, []);
  assert.deepEqual(result.receipts, []);
  assert.deepEqual(result.problems, []);
  assert.equal(calls.length, 0);
});

test("F-003 the after phase of a read-only feature still runs its visible step", async () => {
  const calls = [];
  const store = { check: async (executionId, request) => { calls.push(request); return { outcome: "verified", evidence_id: "E-1", claim: request.claim }; } };
  const feature = readOnlyFeature();
  const result = await runEvidence(base(feature, "after", store));
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].claim, `${feature.id}.item-visible`);
  assert.equal(result.steps.length, 1);
  assert.equal(result.receipts.length, 1);
});

test("F-003 an invalid phase value is still refused", async () => {
  const store = { check: async () => { throw new Error("no step should run"); } };
  const result = await runEvidence(base(readOnlyFeature(), "during", store));
  assert.equal(result.ok, false);
  assert.match(result.problems.join("\n"), /phase must be/);
});
