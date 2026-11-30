import assert from "node:assert/strict";
import test from "node:test";
import { findingCheckReplacementMatches } from "../server/impl.mjs";

test("replacement requires two observations of one procedure on the original and fixed revisions", () => {
  const before = { heads: { ".": "before" }, digest: "bad" };
  const after = { heads: { ".": "after" }, digest: "good" };
  const original = { claim: "F-4", source: before, environment_sha256: "recipe" };
  const baseline = { ...original, service: "web", argv: ["test-probe"], expected: "broken", outcome: "verified" };
  const fixed = { ...baseline, source: after, expected: "fixed", outcome: "contradicted" };
  assert.equal(findingCheckReplacementMatches(original, baseline, fixed, after), true);
  assert.equal(findingCheckReplacementMatches(original, { ...baseline, source: after }, fixed, after), false);
  assert.equal(findingCheckReplacementMatches(original, baseline, { ...fixed, expected: "broken" }, after), false);
  assert.equal(findingCheckReplacementMatches(original, baseline, { ...fixed, argv: ["other-probe"] }, after), false);
  assert.equal(findingCheckReplacementMatches(original, baseline, { ...fixed, claim: "F-5" }, after), false);
  assert.equal(findingCheckReplacementMatches(original, baseline, fixed, before), false);
});
