import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, TRACKER_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-routing-");
after(env.cleanup);

const {
  loadModelsCatalog,
  validateModelsCatalog,
  resolveModelConfig,
  resolveModelForEffort,
  validateStageModels,
  checkExecutorHigh,
  effortRank,
  providerEffortError,
  deciderConfig,
  lightConfig,
} = await import("../server/model-config.mjs");
const { ROUTING_POLICY_V1, ROUTING_POLICY_V2, validate, policyFor, EXECUTOR_STATE_SCHEMA } = await import("../server/router-schema.mjs");
const { defaultMenu, validateMenu, decide, applyGuards } = await import("../server/router.mjs");
const { derivePolicyV2, nearestRank, floor05, round05 } = await import("../server/routing-derive.mjs");

const SPEC_SETTINGS = path.join(TRACKER_ROOT, "bin", "spec-settings.mjs");
const MODEL_CONFIG = path.join(TRACKER_ROOT, "bin", "model-config.mjs");

describe("model-config catalog and resolution", () => {
  test("loads and validates bundled models.json catalog", () => {
    const cat = loadModelsCatalog();
    assert.ok(cat && typeof cat === "object");
    assert.doesNotThrow(() => validateModelsCatalog(cat, "models.json"));
    assert.ok(effortRank("high") > effortRank("low"));
    assert.equal(providerEffortError("codex", "high"), null);
    assert.ok(typeof providerEffortError("codex", "not-an-effort") === "string");
    assert.ok(deciderConfig());
    assert.ok(lightConfig());
  });

  test("resolveModelConfig, resolveModelForEffort, validateStageModels, and checkExecutorHigh", () => {
    const cfg = resolveModelConfig("build", "codex");
    assert.ok(cfg && typeof cfg === "object");
    const m = resolveModelForEffort("codex", cfg.model, "high");
    assert.ok(m && typeof m === "object");
    const cat = loadModelsCatalog();
    const sm = validateStageModels({}, cat);
    assert.ok(sm && typeof sm === "object");
    assert.throws(() => checkExecutorHigh({ model: "bad model!", effort: "high" }, "codex", "settings"));
  });
});

describe("router-schema and router decide/guards", () => {
  test("defaultMenu validates and policyFor returns policy", () => {
    const menu = defaultMenu();
    const vr = validateMenu(menu);
    assert.equal(vr.ok, true, JSON.stringify(vr));
    assert.ok(policyFor(ROUTING_POLICY_V1.version));
    assert.ok(policyFor(ROUTING_POLICY_V2.version));
    assert.ok(EXECUTOR_STATE_SCHEMA && typeof EXECUTOR_STATE_SCHEMA === "object");
  });

  const validReq = (overrides = {}) => ({
    point: "executor",
    role: "executor",
    mode: "live",
    menu: defaultMenu(),
    ceiling: "high",
    fixed: { vendor: "codex", model: "fixed-model", effort: "medium", tier: null },
    state: {
      point: "executor",
      task_id: "T-1",
      title: "implement auth middleware",
      step_text: "implement auth middleware",
      files: ["src/auth.mjs"],
      stakes: null,
      role: "executor",
      iteration: 1,
      reviews: null,
      streak: 0,
      integrity_flags: null,
    },
    facts: {
      protected: false,
      streak: 0,
      iteration: 1,
      replan: false,
      prev_tier: null,
      min_tier: null,
      fixed_reason: null,
      locked_vendor: null,
      tests_docs_only: false,
      changed_lines: 10,
    },
    id: "d-1",
    iteration: 1,
    ...overrides,
  });

  test("decide returns null when off, routes with fake answer in live mode, and falls back on malformed answer", () => {
    const prevKill = process.env.SPEC_ROUTING;
    const prevFake = process.env.REVIEW_TRACKER_JEV_FAKE;
    delete process.env.SPEC_ROUTING;
    process.env.REVIEW_TRACKER_JEV_FAKE = "1";
    try {
      assert.equal(decide(validReq({ mode: "off" })), null);

      // Malformed / null score falls back cleanly with invalid answer
      process.env.REVIEW_TRACKER_ROUTING_FAKE = JSON.stringify({ complexity: null });
      try {
        const dBad = decide(validReq({ mode: { mode: "live", mode_reason: "test" } }));
        assert.equal(dBad.fallback, "invalid answer");
        assert.equal(dBad.answers, null);
        assert.equal(dBad.answers_received.complexity.score, null);
      } finally {
        delete process.env.REVIEW_TRACKER_ROUTING_FAKE;
      }

      // Valid fake answer routes normally without hitting network
      process.env.REVIEW_TRACKER_ROUTING_FAKE = JSON.stringify({ complexity: 3, capability: 3, deep: 0.9, stakes: 0.1 });
      try {
        const dOk = decide(validReq({ mode: { mode: "live", mode_reason: "test" } }));
        assert.equal(dOk.fallback, undefined);
        assert.ok(["quick", "standard", "high"].includes(dOk.routed.tier));
      } finally {
        delete process.env.REVIEW_TRACKER_ROUTING_FAKE;
      }
    } finally {
      if (prevKill === undefined) delete process.env.SPEC_ROUTING;
      else process.env.SPEC_ROUTING = prevKill;
      if (prevFake === undefined) delete process.env.REVIEW_TRACKER_JEV_FAKE;
      else process.env.REVIEW_TRACKER_JEV_FAKE = prevFake;
    }
  });

  test("applyGuards respects ceiling and protected escalation", () => {
    const capped = applyGuards({ tier: "high", point: "executor", role: "executor", facts: {}, ceiling: "standard" });
    assert.equal(capped.tier, "standard");
  });
});

describe("routing-derive pure math", () => {
  test("floor05, round05, nearestRank, and derivePolicyV2", () => {
    assert.equal(floor05(0.68), 0.65);
    assert.equal(round05(0.68), 0.7);
    assert.equal(nearestRank([10, 20, 30, 40], 0.5), 20);

    const decisions = [1, 2, 3, 4].map((score) => ({
      point: "executor",
      iteration: 1,
      answers: {
        complexity: { score },
        capability_deserved: { score },
        needs_deep_reasoning: { noul: score * 0.2 },
      },
    }));
    const derived = derivePolicyV2(decisions, ROUTING_POLICY_V1);
    assert.equal(derived.population, 4);
    assert.ok(derived.cut_high >= derived.cut_standard);
  });
});

describe("spec-settings CLI round-trip", () => {
  test("sets, reads, and unsets settings in isolated HOME", () => {
    const childEnv = cleanChildEnv({ HOME: env.home, XDG_CONFIG_HOME: path.join(env.root, "xdg") });
    delete childEnv.SPEC_ROUTING;
    const run = (...args) => spawnSync(process.execPath, [SPEC_SETTINGS, ...args], { encoding: "utf8", env: childEnv });

    assert.equal(run("set", "routing", "shadow").status, 0);
    const shown = run("show", "--json");
    assert.equal(shown.status, 0, shown.stderr);
    const data = JSON.parse(shown.stdout);
    assert.equal(data.routing?.saved ?? data.saved?.routing, "shadow");

    assert.equal(run("set", "hold-policy", "ask_timeout:30").status, 0);
    assert.equal(run("unset", "routing").status, 0);
    assert.equal(run("unset", "hold-policy").status, 0);
  });

  test("the health audit has its own preset: gpt-6-luna at high, changed with ralph-health, apart from the attester", () => {
    const childEnv = cleanChildEnv({ HOME: env.home, XDG_CONFIG_HOME: path.join(env.root, "xdg-health"), CODEX_COMPANION_MODEL: "gpt-6.1-terra" });
    const run = (...args) => spawnSync(process.execPath, args, { encoding: "utf8", env: childEnv });
    const set = (value) => run(SPEC_SETTINGS, "set", "ralph-health", value);
    const health = () => {
      const { provider, model, effort } = JSON.parse(run(MODEL_CONFIG, "health").stdout);
      return `${provider}:${model}@${effort}`;
    };

    assert.equal(run(SPEC_SETTINGS, "set", "ralph-attester", "codex:gpt-6.3-astra").status, 0);
    assert.equal(health(), "codex:gpt-6-luna@high");
    assert.equal(set("codex:gpt-6.2-sol@medium").status, 0);
    assert.equal(health(), "codex:gpt-6.2-sol@medium");
    assert.match(run(SPEC_SETTINGS, "show").stdout, /^RALPH health: +codex:gpt-6\.2-sol@medium /m);
    assert.doesNotMatch(run(SPEC_SETTINGS, "args", "--stage", "build").stdout, /health/);
    assert.equal(set("codex@ultra").status, 1);
    assert.equal(set("claude").status, 0);
    assert.equal(health(), "claude:claude-sonnet-5-6@high");
  });
});
