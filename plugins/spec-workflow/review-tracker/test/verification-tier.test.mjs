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

test("planning depth keeps the default roster and bounds the contested design option", async () => {
  const { planningProfile } = await import("../server/planning-profile.mjs");
  const simple = planningProfile({ tasks: [{}] });
  assert.equal(simple.depth, "routine");
  assert.equal(simple.review.mode, "adversary");
  const spread = planningProfile({ tasks: [{ repo: "web" }, { repo: "api" }] });
  assert.deepEqual(spread.reasons, ["cross-repository contract"]);
  assert.equal(spread.review.extra_attack_lanes, 0);
  const contested = planningProfile({ tasks: [{}] }, { contested: true });
  assert.equal(contested.depth, "architecture");
  assert.deepEqual(contested.review, { mode: "combo", extra_attack_lanes: 1, competing_designs: 2 });
});

test("an explicit engineering profile binds all evidence requirements to traced acceptance claims", async () => {
  const { engineeringProfile } = await import("../server/verification-tier.mjs");
  const acs = [{ ac: "AC-1" }, { ac: "AC-2" }];
  assert.equal(engineeringProfile("# Ordinary plan", acs).profile, null);
  const refactor = engineeringProfile("## Verification profile\nProfile: refactor\n- behavioral-baseline: AC-1\n- behavior-after: AC-2\n## Steps\n", acs);
  assert.deepEqual(refactor.problems, []);
  assert.deepEqual(refactor.profile.claims, { "behavioral-baseline": "AC-1", "behavior-after": "AC-2" });
  const bad = engineeringProfile("## Verification profile\nProfile: bug-fix\n- failing-before: AC-404\n- passing-after: AC-2", acs);
  assert.match(bad.problems[0], /failing-before.*AC/);
  assert.doesNotMatch(bad.problems.join(" "), /passing-after/);
});

test("a model profile is offered only for a model covered by the calibration", () => {
  const calibrated = launchConfiguration({ vendor: "codex", model: "gpt-6.2-sol", effort: "medium", guidance: "model-v1" });
  assert.equal(calibrated.guidance, "model-v1");
  assert.match(guidanceText(calibrated), /three separate lines/);
  assert.equal(launchConfiguration({ vendor: "codex", model: "different", guidance: "model-v1" }).guidance, "off");
});

test("shared model defaults validate provider overrides and can be frozen on a run", async () => {
  const { modelDefaults, resolveModelConfig } = await import("../server/model-config.mjs");
  const env = { CLAUDE_COMPANION_MODEL: "claude-custom" };
  const defaults = modelDefaults(env);
  env.CLAUDE_COMPANION_MODEL = "claude-changed";
  assert.equal(defaults.claude, "claude-custom");
  assert.equal(resolveModelConfig("plan", "claude", {}, {}).model, "claude-fable-5-2");
  assert.equal(resolveModelConfig("pr-review", "claude", { model: "specified" }, env).model, "specified");
  assert.equal(resolveModelConfig("plan", "muse", {}, {}).model, "muse-wonder-1.0");
  assert.equal(resolveModelConfig("plan", "grok", {}, {}).model, "grok-4.7-build-fast");
  assert.throws(() => resolveModelConfig("plan", "other"), /unknown provider/);
  assert.throws(() => resolveModelConfig("plan", "codex", { effort: "unlimited" }), /effort/);
});

test("mixed plans can give each step its own profile and cannot claim a sibling step's AC", async () => {
  const { engineeringProfiles } = await import("../server/verification-tier.mjs");
  const acs = [{ ac: "AC-1", steps: [1] }, { ac: "AC-2", steps: [2] }];
  const tasks = [
    { id: "T-1", plan_step: "1", ac_refs: ["AC-1"], step_text: "Verification profile: bug-fix\n- failing-before: AC-1\n- passing-after: AC-1" },
    { id: "T-2", plan_step: "2", ac_refs: ["AC-2"], step_text: "Verification profile: visual-parity\n- frozen-reference: AC-2\n- independent-comparison: AC-2" },
  ];
  const good = engineeringProfiles("", acs, tasks);
  assert.deepEqual(good.problems, []);
  assert.equal(good.tasksById["T-2"].name, "visual-parity");
  const bad = engineeringProfiles("", acs, [{ ...tasks[0], step_text: tasks[0].step_text.replace("passing-after: AC-1", "passing-after: AC-2") }]);
  assert.match(bad.problems[0], /T-1.*passing-after/);
});
