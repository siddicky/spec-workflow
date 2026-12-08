import { test } from "node:test";
import assert from "node:assert/strict";
import { adaptiveReviewReason, verificationTier } from "../server/verification-tier.mjs";
import { guidancePolicy, guidanceText, launchConfiguration } from "../server/executor-guidance.mjs";

test("verification tiers record every obligation and are insensitive to model effort", () => {
  const checks = [{ ac: "AC-1", cmd: "node --test test.mjs", check_kind: "behavioral_test" }];
  const input = { checks, approvedRuntime: true, runtimeClaims: ["P-1", "AC-1", "AC-1"], reproductions: ["R-2", "R-1"] };
  const expected = verificationTier(input);
  assert.equal(expected.tier, "runtime");
  assert.deepEqual(expected.runtime, ["AC-1", "P-1"]);
  assert.deepEqual(expected.reproductions, ["R-1", "R-2"]);
  assert.equal(expected.host[0].cmd, checks[0].cmd);
  for (const effort of ["low", "high"]) assert.deepEqual(verificationTier({ ...input, effort }), expected);
  assert.equal(verificationTier({ ...input, approvedRuntime: false }).tier, "behavioral");
  assert.equal(verificationTier({ checks: [], runtimeClaims: [], reproductions: [], approvedRuntime: false }).tier, "static");
});

test("adaptive review escalates deterministically at the boundary or after an unresolved fix", () => {
  const normal = { wave: 2, boundary: 3 };
  assert.equal(adaptiveReviewReason(normal), null);
  assert.match(adaptiveReviewReason({ ...normal, wave: 3 }), /integration boundary/);
  assert.match(adaptiveReviewReason({ ...normal, unresolvedReproduction: true }), /unresolved executable evidence/);
  assert.match(adaptiveReviewReason({ ...normal, replan: true }), /replan threshold/);
  assert.match(adaptiveReviewReason({ ...normal, final: true }), /final completion/);
});

test("executor profiles are opt-in and distinguish a companion default from an explicit model", () => {
  const fixed = launchConfiguration({ vendor: "codex", model: "gpt-test", effort: "high", guidance: "vendor-v1" });
  assert.equal(fixed.guidance, "vendor-v1");
  assert.equal(fixed.model_source, "explicit");
  assert.match(guidanceText(fixed), /observed output/);
  const defaults = launchConfiguration({ vendor: "claude" });
  assert.equal(defaults.model, null);
  assert.equal(defaults.model_source, "companion_default");
  assert.equal(guidanceText(defaults), "");
  assert.throws(() => guidancePolicy("unknown"), /executor_guidance/);
});
