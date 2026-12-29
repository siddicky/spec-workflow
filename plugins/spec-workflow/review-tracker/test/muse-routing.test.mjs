import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, putRealGitFirstOnPath, TRACKER_ROOT } from "./helpers/env.mjs";
import {
  makeRepo,
  makeWorkspace,
  writePlan,
  claimsOf,
  execRules,
  runtimeFor,
  createNewRulesBuild,
  installFakeDocker,
  refused,
  read,
  write,
} from "./helpers/realign.mjs";

const origNodeTestContext = process.env.NODE_TEST_CONTEXT;
const prevPath = process.env.PATH;
const env = setupTestEnv("rt-muse-routing-");
if (origNodeTestContext !== undefined) process.env.NODE_TEST_CONTEXT = origNodeTestContext;
putRealGitFirstOnPath();
const prevSettingsEnv = process.env.SPEC_WORKFLOW_SETTINGS;
const settingsFile = path.join(env.root, "settings.json");
process.env.SPEC_WORKFLOW_SETTINGS = settingsFile;

after(() => {
  process.env.PATH = prevPath;
  if (prevSettingsEnv === undefined) delete process.env.SPEC_WORKFLOW_SETTINGS;
  else process.env.SPEC_WORKFLOW_SETTINGS = prevSettingsEnv;
  env.cleanup();
});

const { tools } = await import("../server/review-tracker.mjs");
const { loadModelsCatalog, validateStageModels, checkExecutorHigh, resolveStageRoleDefaults } = await import("../server/model-config.mjs");
const { defaultMenu, validateMenu, validateLegacyMenu, replayDecision, replayDifferences } = await import("../server/router.mjs");
const { FIXED_SCHEMA, validate } = await import("../server/router-schema.mjs");
const { effortError } = await import("../server/prompts.mjs");

const SPEC_SETTINGS = path.join(TRACKER_ROOT, "bin", "spec-settings.mjs");
const IDENTICAL_PLAYWRIGHT = {
  command: "npx",
  args: ["@playwright/mcp@0.0.83", "--headless", "--isolated", "--output-dir", "${QA_DIR}"],
};

const dock = installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(claimsOf({ steps: 3 })),
});

function runSettings(...args) {
  const childEnv = cleanChildEnv({
    HOME: env.home,
    SPEC_WORKFLOW_SETTINGS: settingsFile,
  });
  delete childEnv.SPEC_ROUTING;
  return spawnSync(process.execPath, [SPEC_SETTINGS, ...args], {
    encoding: "utf8",
    env: childEnv,
  });
}

function clearSettingsFile() {
  fs.rmSync(settingsFile, { force: true });
}

function parseShellArgValue(command, flag) {
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|\\s)(?:'${escaped}'|"${escaped}"|${escaped})\\s+(?:'([^']*)'|"([^"]*)"|(\\S+))`);
  const m = re.exec(command);
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
}

const refusedCall = (fn) => refused(Promise.resolve().then(fn));

async function withLiveFakeRouting(fakeSpec, fn) {
  const prevKill = process.env.SPEC_ROUTING;
  const prevJev = process.env.REVIEW_TRACKER_JEV_FAKE;
  const prevRoute = process.env.REVIEW_TRACKER_ROUTING_FAKE;
  delete process.env.SPEC_ROUTING;
  process.env.REVIEW_TRACKER_JEV_FAKE = "1";
  process.env.REVIEW_TRACKER_ROUTING_FAKE = JSON.stringify(fakeSpec);
  try {
    return await fn();
  } finally {
    if (prevKill === undefined) delete process.env.SPEC_ROUTING;
    else process.env.SPEC_ROUTING = prevKill;
    if (prevJev === undefined) delete process.env.REVIEW_TRACKER_JEV_FAKE;
    else process.env.REVIEW_TRACKER_JEV_FAKE = prevJev;
    if (prevRoute === undefined) delete process.env.REVIEW_TRACKER_ROUTING_FAKE;
    else process.env.REVIEW_TRACKER_ROUTING_FAKE = prevRoute;
  }
}

describe("AC-1.E1: settings round-trip, create and resume with explicit Muse models (P-1.1)", () => {
  test("saves Muse Spark + Ember high preset with sibling settings, starts and resumes build without falling back to Wonder", async () => {
    clearSettingsFile();
    try {
      assert.equal(runSettings("set", "auto", "on").status, 0);
      assert.equal(runSettings("set", "hold-policy", "always_back").status, 0);
      assert.equal(runSettings("set", "routing", "live").status, 0);
      assert.equal(runSettings("set", "routing-ceiling", "high").status, 0);
      assert.equal(runSettings("set", "ralplan-model", "claude=claude-fable-5-2").status, 0);
      assert.equal(runSettings("set", "ralph-attester", "agy:gemini-4-neon").status, 0);
      assert.equal(runSettings("set", "ralph-visual", "codex:gpt-6.1-terra").status, 0);
      const setExe = runSettings("set", "ralph-executor", "muse:muse-spark-1.3");
      assert.equal(setExe.status, 0, setExe.stderr);
      const setHigh = runSettings("set", "ralph-executor-high", "muse-ember-1.1@high");
      assert.equal(setHigh.status, 0, setHigh.stderr);

      const savedRaw = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
      assert.equal(savedRaw.auto, true);
      assert.equal(savedRaw.hold_policy, "always_back");
      assert.equal(savedRaw.routing, "live");
      assert.equal(savedRaw.routing_ceiling, "high");
      assert.equal(savedRaw.stage_models.ralplan.claude, "claude-fable-5-2");
      assert.deepEqual(savedRaw.stage_models.ralph.attester, { provider: "agy", model: "gemini-4-neon" });
      assert.deepEqual(savedRaw.stage_models.ralph.visual, { provider: "codex", model: "gpt-6.1-terra" });
      assert.deepEqual(savedRaw.stage_models.ralph.executor, {
        provider: "muse",
        model: "muse-spark-1.3",
        high: { model: "muse-ember-1.1", effort: "high" },
      });

      const showOut = runSettings("show", "--json");
      assert.equal(showOut.status, 0, showOut.stderr);
      const shown = JSON.parse(showOut.stdout);
      assert.equal(shown.stage_models.effective.ralph.executor.provider, "muse");
      assert.equal(shown.stage_models.effective.ralph.executor.model, "muse-spark-1.3");
      assert.deepEqual(shown.stage_models.effective.ralph.executor.high, { model: "muse-ember-1.1", effort: "high" });

      const argsOut = runSettings("args", "--stage", "build");
      assert.equal(argsOut.status, 0, argsOut.stderr);
      const buildArgs = JSON.parse(argsOut.stdout);
      assert.equal(buildArgs.executor, "muse");
      assert.equal(buildArgs.executor_model, "muse-spark-1.3");
      assert.equal(buildArgs.executor_high_model, "muse-ember-1.1");
      assert.equal(buildArgs.executor_high_effort, "high");
      assert.equal(buildArgs.auto, true);
      assert.equal(buildArgs.hold_policy, "always_back");

      const roles = resolveStageRoleDefaults(process.env);
      assert.equal(roles.ralph.executor.provider, "muse");
      assert.equal(roles.ralph.executor.model, "muse-spark-1.3");
      assert.deepEqual(roles.ralph.executor.high, { model: "muse-ember-1.1", effort: "high" });

      dock.setControl({
        model: { services: { web: { build: { context: "." } } } },
        exec: execRules(claimsOf({ steps: 2 })),
      });
      const repo = makeRepo(env.root, "p11-repo", { stateDir: env.stateDir });
      const plan = writePlan(env.root, "p11-plan", { steps: 2 });
      const created = await createNewRulesBuild(tools, env.root, {
        name: "p11-build",
        repo,
        plan,
        plan_opts: { steps: 2 },
        params: {
          auto: buildArgs.auto,
          hold_policy: buildArgs.hold_policy,
          routing: buildArgs.routing,
          routing_ceiling: buildArgs.routing_ceiling,
        },
      });
      assert.equal(created.resumed, false);
      assert.equal(created.executor, "muse");
      assert.equal(created.executor_model, "muse-spark-1.3");
      assert.notEqual(created.executor_model, "muse-wonder-1.0");
      assert.deepEqual(created.executor_high, { model: "muse-ember-1.1", effort: "high" });
      assert.equal(created.attester, "agy");
      assert.equal(created.visual_provider, "codex");
      assert.equal(created.auto, true);
      assert.equal(created.hold_policy, "always_back");

      await tools.route_wave.run({ run_id: created.run_id, candidates: ["T-1"] });
      const assigned = await tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-1" });
      assert.equal(parseShellArgValue(assigned.command, "--executor-lane"), "muse");
      assert.equal(parseShellArgValue(assigned.command, "--executor-model"), "muse-spark-1.3");
      assert.doesNotMatch(assigned.command, /muse-wonder-1\.0/);

      assert.equal(runSettings("set", "ralph-executor", "claude:claude-sonnet-5-6").status, 0);
      const resumed = await tools.create_impl_run.run({
        plan_path: plan,
        repo,
        path_env: process.env.PATH,
        runtime: runtimeFor(claimsOf({ steps: 2 })),
      });
      assert.equal(resumed.resumed, true);
      assert.equal(resumed.run_id, created.run_id);
      assert.equal(resumed.executor, "muse");
      assert.equal(resumed.executor_model, "muse-spark-1.3");
      assert.deepEqual(resumed.executor_high, { model: "muse-ember-1.1", effort: "high" });
      assert.equal(resumed.auto, true);
      assert.equal(resumed.hold_policy, "always_back");
      assert.equal(resumed.visual_provider, "codex");
      assert.equal(resumed.attester, "agy");
    } finally {
      clearSettingsFile();
    }
  });
});

describe("AC-1.E1: switching Gemini <-> Muse with pin and repin semantics (P-1.2)", () => {
  test("preserves pinned lane provider on switch, assigns new lanes to switched provider, and repins idle lane explicitly", async () => {
    clearSettingsFile();
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 3 })),
    });
    const repo = makeRepo(env.root, "p12-repo", { stateDir: env.stateDir });
    const plan = writePlan(env.root, "p12-plan", { steps: 3 });
    const run = await createNewRulesBuild(tools, env.root, {
      name: "p12-build",
      repo,
      plan,
      plan_opts: { steps: 3 },
      params: {
        executor: "agy",
        executor_model: "gemini-4-neon",
        attester: "codex",
      },
    });
    assert.equal(run.executor, "agy");
    assert.equal(run.attester, "codex");

    await tools.route_wave.run({ run_id: run.run_id, candidates: ["T-1", "T-2", "T-3"] });
    const a1 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    assert.equal(parseShellArgValue(a1.command, "--executor-lane"), "agy");

    const toMuse = await tools.set_run_executor.run({
      run_id: run.run_id,
      executor: "muse",
      executor_model: "muse-spark-1.3",
      executor_effort: "high",
      executor_high_model: "muse-ember-1.1",
      executor_high_effort: "high",
      reason: "switch open Gemini run to Muse",
    });
    assert.equal(toMuse.changed, true);
    assert.deepEqual(toMuse.change.pinned_lanes, [a1.lane_id]);

    const statusAfterSwitch = await tools.impl_status.run({ run_id: run.run_id });
    assert.equal(statusAfterSwitch.executor_settings.executor, "muse");
    assert.equal(statusAfterSwitch.executor_settings.executor_model, "muse-spark-1.3");
    const lane1AfterSwitch = statusAfterSwitch.lanes.find((l) => l.id === a1.lane_id);
    assert.equal(lane1AfterSwitch.executor, "agy");
    assert.equal(lane1AfterSwitch.executor_pinned.executor, "agy");

    const a2 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-2" });
    assert.equal(parseShellArgValue(a2.command, "--executor-lane"), "muse");
    assert.equal(parseShellArgValue(a2.command, "--executor-model"), "muse-spark-1.3");

    await tools.reset_lane.run({ run_id: run.run_id, lane_id: a1.lane_id });
    const a1StillPinned = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    assert.equal(a1StillPinned.lane_id, a1.lane_id);
    assert.equal(parseShellArgValue(a1StillPinned.command, "--executor-lane"), "agy");

    await tools.reset_lane.run({ run_id: run.run_id, lane_id: a1.lane_id });
    const repinned = await tools.set_run_executor.run({
      run_id: run.run_id,
      executor: "muse",
      executor_model: "muse-spark-1.3",
      executor_effort: "high",
      executor_high_model: "muse-ember-1.1",
      executor_high_effort: "high",
      repin_lanes: true,
      reason: "move idle L-1 to Muse",
    });
    assert.equal(repinned.repinned_lanes.length, 1);
    assert.equal(repinned.repinned_lanes[0].lane_id, a1.lane_id);
    assert.equal(repinned.repinned_lanes[0].from.executor, "agy");

    const trackerAfterRepin = read(run.state_file);
    const l1State = trackerAfterRepin.lanes.find((l) => l.id === a1.lane_id);
    assert.equal(l1State.executor, "muse");
    assert.equal(l1State.executor_pinned, undefined);
    assert.equal(l1State.executor_repins.length, 1);
    assert.equal(l1State.executor_repins[0].from.executor, "agy");
    assert.equal(l1State.executor_repins[0].to, "muse");

    const a1Repinned = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    assert.equal(parseShellArgValue(a1Repinned.command, "--executor-lane"), "muse");
    assert.equal(parseShellArgValue(a1Repinned.command, "--executor-model"), "muse-spark-1.3");

    const backToAgy = await tools.set_run_executor.run({
      run_id: run.run_id,
      executor: "agy",
      executor_model: "gemini-4-neon",
      reason: "switch back to Gemini",
    });
    assert.equal(backToAgy.changed, true);
    assert.ok(backToAgy.change.pinned_lanes.includes(a1.lane_id));
    assert.ok(backToAgy.change.pinned_lanes.includes(a2.lane_id));

    const a3 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-3" });
    assert.equal(parseShellArgValue(a3.command, "--executor-lane"), "agy");

    const resumed = await tools.create_impl_run.run({
      plan_path: plan,
      repo,
      path_env: process.env.PATH,
      runtime: runtimeFor(claimsOf({ steps: 3 })),
    });
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.executor, "agy");

    const finalStatus = await tools.impl_status.run({ run_id: run.run_id });
    assert.equal(finalStatus.lanes.find((l) => l.id === a1.lane_id).executor, "muse");
    assert.equal(finalStatus.lanes.find((l) => l.id === a2.lane_id).executor, "muse");
    assert.equal(finalStatus.lanes.find((l) => l.id === a3.lane_id).executor, "agy");

    const closed = await tools.close_impl_run.run({ run_id: run.run_id, outcome: "aborted", reason: "test report check" });
    const report = fs.readFileSync(closed.report, "utf8");
    assert.match(report, /## Executors/);
    assert.match(report, new RegExp(`\\| ${a2.lane_id} \\| T-2 \\| muse \\|`));
    assert.match(report, new RegExp(`\\| ${a3.lane_id} \\| T-3 \\| agy \\|`));
    assert.match(report, /ran agy for its first 0 iteration\(s\), moved/);
  });
});

describe("AC-1.E2: live routing selects exact Spark/Ember models and efforts in both orders (P-1.3)", () => {
  const STANDARD_FAKE = { complexity: 2, capability: 2, deep: 0.1, stakes: 0 };
  const HIGH_FAKE = { complexity: 4, capability: 4, deep: 0.9, stakes: 0 };

  for (const preset of [
    {
      name: "Spark base + Ember high (base effort medium)",
      baseModel: "muse-spark-1.3",
      highModel: "muse-ember-1.1",
      baseEffort: "medium",
    },
    {
      name: "Ember base + Spark high (base effort high)",
      baseModel: "muse-ember-1.1",
      highModel: "muse-spark-1.3",
      baseEffort: "high",
    },
  ]) {
    test(`dispatches exact runner model and effort for ${preset.name}`, async () => {
      clearSettingsFile();
      dock.setControl({
        model: { services: { web: { build: { context: "." } } } },
        exec: execRules(claimsOf({ steps: 2 })),
      });
      const slug = preset.baseModel.replace(/[^a-z0-9]/gi, "-");
      const repo = makeRepo(env.root, `p13-${slug}`, { stateDir: env.stateDir });
      const run = await withLiveFakeRouting(STANDARD_FAKE, () => createNewRulesBuild(tools, env.root, {
        name: `p13-${slug}`,
        repo,
        plan_opts: { steps: 2 },
        params: {
          executor: "muse",
          executor_model: preset.baseModel,
          executor_effort: preset.baseEffort,
          executor_high_model: preset.highModel,
          executor_high_effort: "high",
          attester: "codex",
          routing: "live",
        },
      }));
      assert.equal(run.routing.mode, "live");
      await tools.route_wave.run({ run_id: run.run_id, candidates: ["T-1", "T-2"] });

      const stdAssign = await withLiveFakeRouting(STANDARD_FAKE, () =>
        tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" }),
      );
      assert.equal(parseShellArgValue(stdAssign.command, "--executor-lane"), "muse");
      assert.equal(parseShellArgValue(stdAssign.command, "--executor-model"), preset.baseModel);
      assert.equal(parseShellArgValue(stdAssign.command, "--executor-effort"), "medium");
      assert.equal(stdAssign.execution.vendor, "muse");
      assert.equal(stdAssign.execution.model, preset.baseModel);
      assert.equal(stdAssign.execution.effort, "medium");

      const highAssign = await withLiveFakeRouting(HIGH_FAKE, () =>
        tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-2" }),
      );
      assert.equal(parseShellArgValue(highAssign.command, "--executor-lane"), "muse");
      assert.equal(parseShellArgValue(highAssign.command, "--executor-model"), preset.highModel);
      assert.equal(parseShellArgValue(highAssign.command, "--executor-effort"), "high");
      assert.equal(highAssign.execution.vendor, "muse");
      assert.equal(highAssign.execution.model, preset.highModel);
      assert.equal(highAssign.execution.effort, "high");

      assert.doesNotMatch(stdAssign.command, /muse-wonder-1\.0/);
      assert.doesNotMatch(highAssign.command, /muse-wonder-1\.0/);

      const st = await tools.impl_status.run({ run_id: run.run_id });
      const l1 = st.lanes.find((l) => l.id === stdAssign.lane_id);
      const l2 = st.lanes.find((l) => l.id === highAssign.lane_id);
      assert.equal(l1.execution.model, preset.baseModel);
      assert.equal(l1.execution.effort, "medium");
      assert.equal(l2.execution.model, preset.highModel);
      assert.equal(l2.execution.effort, "high");

      const tracker = read(run.state_file);
      assert.equal(tracker.routing.decisions.length, 2);
      for (const d of tracker.routing.decisions) {
        const replayed = replayDecision(d, null, { menu: tracker.routing.menu, ceiling: tracker.routing.ceiling });
        assert.deepEqual(replayDifferences(d, replayed), [], JSON.stringify({ d, replayed }));
      }
      assert.equal(tracker.routing.decisions[0].ran.model, preset.baseModel);
      assert.equal(tracker.routing.decisions[0].ran.effort, "medium");
      assert.equal(tracker.routing.decisions[1].ran.model, preset.highModel);
      assert.equal(tracker.routing.decisions[1].ran.effort, "high");

      const closed = await tools.close_impl_run.run({ run_id: run.run_id, outcome: "aborted", reason: "verify routing report" });
      const report = fs.readFileSync(closed.report, "utf8");
      assert.match(report, /Vendor picks: muse 2/);
    });
  }
});

describe("AC-1.I1: cross-vendor, visual/oracle isolation, legacy menu, and provider efforts (P-1.4)", () => {
  test("splits visual eligibility from executor eligibility in schemas, settings, and runtime while keeping defaults and old providers", async () => {
    clearSettingsFile();
    assert.deepEqual(tools.create_impl_run.schema.properties.visual_provider.enum, ["claude", "codex", "agy"]);
    assert.deepEqual(tools.create_impl_run.schema.properties.executor.enum, ["claude", "codex", "agy", "muse"]);
    assert.deepEqual(tools.set_run_executor.schema.properties.executor.enum, ["claude", "codex", "agy", "muse"]);
    assert.equal(tools.create_impl_run.schema.properties.executor.enum.includes("grok"), false);

    const cat = loadModelsCatalog();
    assert.doesNotThrow(() => validateStageModels({ ralph: { executor: { provider: "muse", model: "muse-spark-1.3" } } }, cat));
    assert.doesNotThrow(() => validateStageModels({ ralph: { attester: { provider: "muse", model: "muse-ember-1.1" } } }, cat));
    assert.throws(() => validateStageModels({ ralph: { visual: { provider: "muse", model: "muse-spark-1.3" } } }, cat), /claude\|codex\|agy/);
    assert.throws(() => validateStageModels({ ralph: { executor: { provider: "grok", model: "grok-4.7-build-fast" } } }, cat), /claude\|codex\|agy\|muse/);
    assert.throws(() => checkExecutorHigh({ model: "claude-opus-5-6", effort: "high" }, "muse", "high"), /claude model.*muse/);

    const badVisual = runSettings("set", "ralph-visual", "muse:muse-spark-1.3");
    assert.equal(badVisual.status, 1);
    assert.match(badVisual.stderr, /ralph-visual: expected <provider>\[:<model>\] with provider in claude\|codex\|agy/);
    assert.equal(fs.existsSync(settingsFile), false);

    const badGrok = runSettings("set", "ralph-executor", "grok:grok-4.7-build-fast");
    assert.equal(badGrok.status, 1);
    assert.match(badGrok.stderr, /ralph-executor: expected <provider>\[:<model>\] with provider in claude\|codex\|agy\|muse/);
    assert.equal(fs.existsSync(settingsFile), false);

    const extraColonExe = runSettings("set", "ralph-executor", "muse:muse-spark-1.3:extra");
    assert.equal(extraColonExe.status, 1);
    assert.match(extraColonExe.stderr, /ralph-executor: expected <provider>\[:<model>\] with provider in claude\|codex\|agy\|muse/);
    assert.equal(fs.existsSync(settingsFile), false);

    const extraColonVis = runSettings("set", "ralph-visual", "codex:gpt-6.1-terra:extra");
    assert.equal(extraColonVis.status, 1);
    assert.match(extraColonVis.stderr, /ralph-visual: expected <provider>\[:<model>\] with provider in claude\|codex\|agy/);
    assert.equal(fs.existsSync(settingsFile), false);

    assert.equal(runSettings("set", "ralph-attester", "muse:muse-ember-1.1").status, 0);
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, "utf8")).stage_models.ralph.attester.provider, "muse");
    clearSettingsFile();

    const fixedMissingVendor = validate(FIXED_SCHEMA, { model: "muse-spark-1.3", effort: "high", tier: null }, { point: "executor" });
    assert.equal(fixedMissingVendor.ok, false);
    assert.ok(fixedMissingVendor.errors.some((e) => /fixed\.vendor: is missing/.test(e)));
    const fixedNullVendor = validate(FIXED_SCHEMA, { vendor: null, model: "muse-spark-1.3", effort: "high", tier: null }, { point: "executor" });
    assert.equal(fixedNullVendor.ok, false);
    assert.ok(fixedNullVendor.errors.some((e) => /fixed\.vendor: must not be null/.test(e)));
    const fixedMuse = validate(FIXED_SCHEMA, { vendor: "muse", model: "muse-spark-1.3", effort: "high", tier: null }, { point: "executor" });
    assert.equal(fixedMuse.ok, true);
    const fixedGrokBuild = validate(FIXED_SCHEMA, { vendor: "grok", model: "grok-4.7-build-fast", effort: "high", tier: null }, { point: "executor" });
    assert.equal(fixedGrokBuild.ok, false);
    const fixedGrokGate = validate(FIXED_SCHEMA, { vendor: "grok", model: "grok-4.7-build-fast", effort: "high", tier: null }, { point: "gate" });
    assert.equal(fixedGrokGate.ok, true);

    const legacyBaseMenu = {
      claude: [
        { tier: "quick", model: "claude-sonnet-5-6", effort: "low" },
        { tier: "standard", model: "claude-sonnet-5-6", effort: "medium" },
        { tier: "high", model: "claude-opus-5-6", effort: "high" },
      ],
      codex: [
        { tier: "quick", model: "gpt-6.2-sol", effort: "low" },
        { tier: "standard", model: "gpt-6.2-sol", effort: "medium" },
        { tier: "high", model: "gpt-6.3-astra", effort: "high" },
      ],
    };

    write(settingsFile, {
      routing_menu: { ...legacyBaseMenu, executor_vendor: { quick: "codex", standard: "codex", high: "codex" } },
    });
    const migUniform = runSettings("show", "--json");
    assert.equal(migUniform.status, 0, migUniform.stderr);
    const migUniformJson = JSON.parse(migUniform.stdout);
    assert.equal(migUniformJson.settings_file.legacy_migrated_in_memory, true);
    assert.equal(migUniformJson.stage_models.saved.ralph.executor.provider, "codex");
    const migUniformArgs = JSON.parse(runSettings("args", "--stage", "build").stdout);
    assert.equal(migUniformArgs.executor, "codex");

    write(settingsFile, {
      routing_menu: { ...legacyBaseMenu, executor_vendor: { quick: "claude", standard: "codex", high: "codex" } },
    });
    const migMixed = runSettings("show", "--json");
    assert.equal(migMixed.status, 0, migMixed.stderr);
    const migMixedJson = JSON.parse(migMixed.stdout);
    assert.equal(migMixedJson.stage_models.saved?.ralph?.executor, undefined);

    write(settingsFile, {
      routing_menu: { ...legacyBaseMenu, executor_vendor: { quick: "muse", standard: "muse", high: "muse" } },
    });
    const migMuse = runSettings("show", "--json");
    assert.equal(migMuse.status, 0, migMuse.stderr);
    const migMuseJson = JSON.parse(migMuse.stdout);
    assert.equal(migMuseJson.stage_models.saved?.ralph?.executor, undefined);

    write(settingsFile, {
      routing_menu: { ...legacyBaseMenu, executor_vendor: { quick: "codex", standard: "codex", high: "codex" } },
      stage_models: { ralph: { executor: { provider: "muse", model: "muse-spark-1.3" } } },
    });
    const migExisting = runSettings("show", "--json");
    assert.equal(migExisting.status, 0, migExisting.stderr);
    const migExistingJson = JSON.parse(migExisting.stdout);
    assert.equal(migExistingJson.stage_models.saved.ralph.executor.provider, "muse");
    assert.equal(migExistingJson.stage_models.saved.ralph.executor.model, "muse-spark-1.3");
    clearSettingsFile();

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 1 })),
    });
    const repoDefault = makeRepo(env.root, "p14-default", { stateDir: env.stateDir });
    const defaultRun = await createNewRulesBuild(tools, env.root, {
      name: "p14-default",
      repo: repoDefault,
      plan_opts: { steps: 1 },
    });
    assert.equal(defaultRun.executor, "claude");
    assert.equal(defaultRun.attester, "codex");
    assert.equal(defaultRun.visual_provider, "codex");

    for (const exe of ["claude", "codex", "agy"]) {
      const r = makeRepo(env.root, `p14-exe-${exe}`, { stateDir: env.stateDir });
      const b = await createNewRulesBuild(tools, env.root, {
        name: `p14-exe-${exe}`,
        repo: r,
        plan_opts: { steps: 1 },
        params: { executor: exe, attester: exe === "muse" ? "codex" : "muse" },
      });
      assert.equal(b.executor, exe);
      assert.equal(b.attester, "muse");
    }
  });

  test("refuses Muse+Muse on creation, switch, and assignment; allows Gemini+Muse; preserves visual and reference-oracle roles", async () => {
    clearSettingsFile();
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 1 })),
    });
    const repoBad = makeRepo(env.root, "p14-same-vendor", { stateDir: env.stateDir });
    const planBad = writePlan(env.root, "p14-same-vendor", { steps: 1 });
    const errCreate = await refused(tools.create_impl_run.run({
      plan_path: planBad,
      repo: repoBad,
      path_env: process.env.PATH,
      executor: "muse",
      attester: "muse",
      qa_mcp_servers: { playwright: null },
      runtime: runtimeFor(claimsOf({ steps: 1 })),
    }));
    assert.match(errCreate, /same vendor/i);
    assert.equal(fs.existsSync(path.join(repoBad, ".spec-ralph", "tracker.json")), false);

    const errVis = await refused(tools.create_impl_run.run({
      plan_path: planBad,
      repo: repoBad,
      path_env: process.env.PATH,
      executor: "muse",
      attester: "codex",
      visual_provider: "muse",
      qa_mcp_servers: { playwright: null },
      runtime: runtimeFor(claimsOf({ steps: 1 })),
    }));
    assert.match(errVis, /visual_provider must be one of claude\|codex\|agy/);
    assert.equal(fs.existsSync(path.join(repoBad, ".spec-ralph", "tracker.json")), false);

    const repoGm = makeRepo(env.root, "p14-gm", { stateDir: env.stateDir });
    const gmRun = await createNewRulesBuild(tools, env.root, {
      name: "p14-gm",
      repo: repoGm,
      plan_opts: { steps: 1 },
      params: { executor: "agy", attester: "muse" },
    });
    assert.equal(gmRun.executor, "agy");
    assert.equal(gmRun.attester, "muse");

    const beforeSwitch = fs.readFileSync(gmRun.state_file, "utf8");
    const errSwitch = await refusedCall(() => tools.set_run_executor.run({
      run_id: gmRun.run_id,
      executor: "muse",
      reason: "same vendor as attester",
    }));
    assert.match(errSwitch, /same vendor/i);
    assert.equal(fs.readFileSync(gmRun.state_file, "utf8"), beforeSwitch);

    const repoAtt = makeRepo(env.root, "p14-att", { stateDir: env.stateDir });
    const attRun = await createNewRulesBuild(tools, env.root, {
      name: "p14-att",
      repo: repoAtt,
      plan_opts: { steps: 1 },
      params: { executor: "muse", executor_model: "muse-spark-1.3", attester: "agy" },
    });
    await tools.route_wave.run({ run_id: attRun.run_id, candidates: ["T-1"] });
    const lane = await tools.assign_lane_iteration.run({ run_id: attRun.run_id, task_id: "T-1" });
    const stAtt = read(attRun.state_file);
    stAtt.lanes[0].status = "attesting";
    stAtt.lanes[0].iterations = 1;
    stAtt.lanes[0].last_head_sha = stAtt.base_sha;
    write(attRun.state_file, stAtt);
    const errAtt = await refusedCall(() => tools.assign_lane_attest.run({
      run_id: attRun.run_id,
      lane_id: lane.lane_id,
      attester: "muse",
    }));
    assert.match(errAtt, /same vendor/i);

    const repoRoles = makeRepo(env.root, "p14-roles", { stateDir: env.stateDir });
    const rolesPlan = path.join(env.root, "p14-roles.plan.md");
    write(rolesPlan, [
      "# fixture plan",
      "> Status: APPROVED by user on 2026-11-20",
      "",
      "## Steps",
      "",
      "1. **Reference oracle.**",
      "   Files: `ref/impl.mjs`, `ref/harness.test.mjs`",
      "   Depends on: none",
      "2. **Core feature.**",
      "   Files: `src/f1.txt`",
      "   Depends on: step 1",
      "3. **[visual] Screenshot parity check.**",
      "   Files: `e2e/home.spec.ts`",
      "   Depends on: none",
      "4. **Ordinary Muse step.**",
      "   Files: `src/f4.txt`",
      "   Depends on: none",
      "",
      "## Reference oracles",
      "",
      "- AC-1: reference step 1; files `ref/impl.mjs`, `ref/harness.test.mjs`; corpus `ref/corpus/`; interface `f(x)`",
      "",
      "## AC trace table",
      "",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 2 | [behavioral_test] [new] `node ref/harness.test.mjs` |",
      "| AC-2 | 3 | [static_assertion] [new] `test -f e2e/home.spec.ts` |",
      "| AC-3 | 4 | [static_assertion] [new] `test -f src/f4.txt` |",
      "",
    ].join("\n"));
    const roleClaims = ["AC-1", "AC-2", "AC-3", "T-1"];
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(roleClaims),
    });
    const rolesRun = await createNewRulesBuild(tools, env.root, {
      name: "p14-roles",
      repo: repoRoles,
      plan: rolesPlan,
      runtime: runtimeFor(roleClaims),
      params: {
        executor: "muse",
        executor_model: "muse-spark-1.3",
        attester: "agy",
        visual_provider: "codex",
      },
    });
    await tools.route_wave.run({ run_id: rolesRun.run_id, candidates: ["T-1", "T-3", "T-4"] });
    const lRef = await tools.assign_lane_iteration.run({ run_id: rolesRun.run_id, task_id: "T-1" });
    const lVis = await tools.assign_lane_iteration.run({ run_id: rolesRun.run_id, task_id: "T-3" });
    const lCore = await tools.assign_lane_iteration.run({ run_id: rolesRun.run_id, task_id: "T-4" });
    assert.equal(parseShellArgValue(lRef.command, "--executor-lane"), "agy");
    assert.equal(parseShellArgValue(lVis.command, "--executor-lane"), "codex");
    assert.equal(parseShellArgValue(lCore.command, "--executor-lane"), "muse");
  });

  test("validates old three-provider legacy menu, keeps saved menus without Muse working for old executors, and refuses incompatible switches without mutation", async () => {
    clearSettingsFile();
    const legacyMenu = {
      claude: [
        { tier: "quick", model: "claude-sonnet-5-6", effort: "low" },
        { tier: "standard", model: "claude-sonnet-5-6", effort: "medium" },
        { tier: "high", model: "claude-opus-5-6", effort: "high" },
      ],
      codex: [
        { tier: "quick", model: "gpt-6.2-sol", effort: "low" },
        { tier: "standard", model: "gpt-6.2-sol", effort: "medium" },
        { tier: "high", model: "gpt-6.3-astra", effort: "high" },
      ],
      agy: [
        { tier: "quick", model: "gemini-4-neon", effort: "low" },
        { tier: "standard", model: "gemini-4-neon", effort: "medium" },
        { tier: "high", model: "gemini-4-carbon", effort: "high" },
      ],
      executor_vendor: { quick: "run", standard: "run", high: "run" },
    };
    const legOk = validateLegacyMenu(legacyMenu, { effortError, executor: "claude", vendors: ["codex", "agy"] });
    assert.equal(legOk.ok, true, JSON.stringify(legOk));
    assert.equal(legOk.menu.claude.length, 3);
    assert.equal(legOk.menu.codex.length, 3);
    assert.equal(legOk.menu.agy.length, 3);
    assert.deepEqual(legOk.menu.executor_vendor, legacyMenu.executor_vendor);

    const legMuse = validateLegacyMenu(legacyMenu, { effortError, executor: "muse", vendors: ["codex"] });
    assert.equal(legMuse.ok, false);
    assert.match(legMuse.error, /routing_menu\.muse: missing tier list/);

    const menuWithoutMuse = defaultMenu();
    delete menuWithoutMuse.muse;
    assert.equal(validateMenu(menuWithoutMuse, { effortError, vendors: ["claude", "codex", "agy"] }).ok, true);
    assert.equal(validateMenu(menuWithoutMuse, { effortError, vendors: ["muse", "codex"] }).ok, false);

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 1 })),
    });
    const repoOldMenu = makeRepo(env.root, "p14-old-menu", { stateDir: env.stateDir });
    const oldMenuRun = await createNewRulesBuild(tools, env.root, {
      name: "p14-old-menu",
      repo: repoOldMenu,
      plan_opts: { steps: 1 },
      params: {
        executor: "claude",
        attester: "codex",
        routing: "live",
        routing_menu: menuWithoutMuse,
      },
    });
    assert.equal(oldMenuRun.executor, "claude");

    const trackerBefore = fs.readFileSync(oldMenuRun.state_file, "utf8");
    const errSwitch = await refusedCall(() => tools.set_run_executor.run({
      run_id: oldMenuRun.run_id,
      executor: "muse",
      reason: "try switching onto menu without muse",
    }));
    assert.match(errSwitch, /routing_menu\.muse: missing tier list/);
    assert.equal(fs.readFileSync(oldMenuRun.state_file, "utf8"), trackerBefore);

    const repoUltra = makeRepo(env.root, "p14-ultra", { stateDir: env.stateDir });
    const planUltra = writePlan(env.root, "p14-ultra", { steps: 1 });
    const badClaudeEffort = await refused(tools.create_impl_run.run({
      plan_path: planUltra,
      repo: repoUltra,
      path_env: process.env.PATH,
      executor: "claude",
      executor_effort: "ultra",
      qa_mcp_servers: { playwright: null },
      runtime: runtimeFor(claimsOf({ steps: 1 })),
    }));
    assert.match(badClaudeEffort, /executor_effort.*claude/);

    const museUltra = await createNewRulesBuild(tools, env.root, {
      name: "p14-ultra-muse",
      repo: repoUltra,
      plan: planUltra,
      plan_opts: { steps: 1 },
      params: {
        executor: "muse",
        executor_model: "muse-spark-1.3",
        executor_effort: "ultra",
        attester: "codex",
      },
    });
    assert.equal(museUltra.executor_effort, "ultra");
  });
});

describe("QA MCP server provenance, implicit default omission for Muse, and explicit/ambiguous refusals", () => {
  test("single-repo: omits implicit default Playwright for Muse lanes only, keeps it for non-Muse/pinned/visual lanes, and rejects explicit or ambiguous configs", async () => {
    clearSettingsFile();
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 3 })),
    });

    const repoMuse = makeRepo(env.root, "qa-muse-default", { stateDir: env.stateDir });
    const planMuse = path.join(env.root, "qa-muse-default.plan.md");
    write(planMuse, [
      "# fixture plan",
      "> Status: APPROVED by user on 2026-11-20",
      "",
      "## Steps",
      "",
      "1. **Ordinary Muse step.** Files: `src/f1.txt`.",
      "   Depends on: none",
      "2. **[visual] Visual browser step.** Files: `e2e/app.spec.ts`.",
      "   Depends on: none",
      "",
      "## AC trace table",
      "",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 1 | [static_assertion] [new] `test -f src/f1.txt` |",
      "| AC-2 | 2 | [static_assertion] [new] `test -f e2e/app.spec.ts` |",
      "",
    ].join("\n"));
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 2 })),
    });
    const museRun = await createNewRulesBuild(tools, env.root, {
      name: "qa-muse-default",
      repo: repoMuse,
      plan: planMuse,
      plan_opts: { steps: 2 },
      params: {
        executor: "muse",
        executor_model: "muse-spark-1.3",
        attester: "codex",
        qa_mcp_servers: undefined,
      },
    });
    const museTracker = read(museRun.state_file);
    assert.ok(museTracker.qa_mcp_servers.playwright, "shared default playwright is preserved in state");
    assert.deepEqual(museTracker.qa_mcp_servers_explicit, []);

    await tools.route_wave.run({ run_id: museRun.run_id, candidates: ["T-1", "T-2"] });
    const museLane = await tools.assign_lane_iteration.run({ run_id: museRun.run_id, task_id: "T-1" });
    const musePrompt = fs.readFileSync(museLane.prompt_file, "utf8");
    assert.doesNotMatch(musePrompt, /MCP servers for this lane/);
    assert.doesNotMatch(musePrompt, /Playwright runs headless/);
    assert.equal(parseShellArgValue(museLane.command, "--qa-mcp-config"), null);
    assert.equal(fs.existsSync(path.join(path.dirname(museLane.out_dir), "qa-mcp.json")), false);

    const visLane = await tools.assign_lane_iteration.run({ run_id: museRun.run_id, task_id: "T-2" });
    const visPrompt = fs.readFileSync(visLane.prompt_file, "utf8");
    assert.match(visPrompt, /MCP servers for this lane: playwright/);
    assert.ok(parseShellArgValue(visLane.command, "--qa-mcp-config"));
    assert.equal(fs.existsSync(path.join(path.dirname(visLane.out_dir), "qa-mcp.json")), true);

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 2 })),
    });
    const repoSwitch = makeRepo(env.root, "qa-switch-default", { stateDir: env.stateDir });
    const switchRun = await createNewRulesBuild(tools, env.root, {
      name: "qa-switch-default",
      repo: repoSwitch,
      plan_opts: { steps: 2 },
      params: {
        executor: "agy",
        attester: "codex",
        qa_mcp_servers: undefined,
      },
    });
    await tools.route_wave.run({ run_id: switchRun.run_id, candidates: ["T-1", "T-2"] });
    const agyL1 = await tools.assign_lane_iteration.run({ run_id: switchRun.run_id, task_id: "T-1" });
    assert.ok(parseShellArgValue(agyL1.command, "--qa-mcp-config"));
    assert.match(fs.readFileSync(agyL1.prompt_file, "utf8"), /MCP servers for this lane: playwright/);

    await tools.set_run_executor.run({
      run_id: switchRun.run_id,
      executor: "muse",
      executor_model: "muse-spark-1.3",
      reason: "switch to muse with default playwright",
    });
    const afterSwitchTracker = read(switchRun.state_file);
    assert.ok(afterSwitchTracker.qa_mcp_servers.playwright, "shared qa_mcp_servers not mutated on switch");
    assert.deepEqual(afterSwitchTracker.qa_mcp_servers_explicit, []);

    await tools.reset_lane.run({ run_id: switchRun.run_id, lane_id: agyL1.lane_id });
    const agyL1Again = await tools.assign_lane_iteration.run({ run_id: switchRun.run_id, task_id: "T-1" });
    const agyL1McpPath = parseShellArgValue(agyL1Again.command, "--qa-mcp-config");
    assert.ok(agyL1McpPath);
    assert.ok(read(agyL1McpPath).mcpServers.playwright);
    assert.match(fs.readFileSync(agyL1Again.prompt_file, "utf8"), /MCP servers for this lane: playwright/);

    const museL2 = await tools.assign_lane_iteration.run({ run_id: switchRun.run_id, task_id: "T-2" });
    assert.equal(parseShellArgValue(museL2.command, "--qa-mcp-config"), null);
    assert.doesNotMatch(fs.readFileSync(museL2.prompt_file, "utf8"), /MCP servers for this lane/);
    assert.equal(fs.existsSync(path.join(path.dirname(museL2.out_dir), "qa-mcp.json")), false);

    await tools.reset_lane.run({ run_id: switchRun.run_id, lane_id: agyL1.lane_id });
    await tools.set_run_executor.run({
      run_id: switchRun.run_id,
      executor: "muse",
      executor_model: "muse-spark-1.3",
      repin_lanes: true,
      reason: "repin L-1 to muse",
    });
    const l1AsMuse = await tools.assign_lane_iteration.run({ run_id: switchRun.run_id, task_id: "T-1" });
    assert.equal(parseShellArgValue(l1AsMuse.command, "--qa-mcp-config"), null);
    assert.doesNotMatch(fs.readFileSync(l1AsMuse.prompt_file, "utf8"), /MCP servers for this lane/);
    assert.equal(fs.existsSync(path.join(path.dirname(l1AsMuse.out_dir), "qa-mcp.json")), false);

    const repoExp = makeRepo(env.root, "qa-explicit-pw", { stateDir: env.stateDir });
    const planExp = writePlan(env.root, "qa-explicit-pw", { steps: 1 });
    const errExpCreate = await refused(tools.create_impl_run.run({
      plan_path: planExp,
      repo: repoExp,
      path_env: process.env.PATH,
      executor: "muse",
      attester: "codex",
      qa_mcp_servers: { playwright: IDENTICAL_PLAYWRIGHT },
      runtime: runtimeFor(claimsOf({ steps: 1 })),
    }));
    assert.match(errExpCreate, /explicit qa_mcp_servers.*playwright/i);
    assert.equal(fs.existsSync(path.join(repoExp, ".spec-ralph", "tracker.json")), false);

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 1 })),
    });
    const agyExplicit = await createNewRulesBuild(tools, env.root, {
      name: "qa-agy-explicit",
      repo: repoExp,
      plan: planExp,
      plan_opts: { steps: 1 },
      params: {
        executor: "agy",
        attester: "codex",
        qa_mcp_servers: { playwright: IDENTICAL_PLAYWRIGHT },
      },
    });
    const expTrackerBefore = fs.readFileSync(agyExplicit.state_file, "utf8");
    const errExpSwitch = await refusedCall(() => tools.set_run_executor.run({
      run_id: agyExplicit.run_id,
      executor: "muse",
      reason: "attempt switch with explicit identical playwright",
    }));
    assert.match(errExpSwitch, /explicit qa_mcp_servers.*playwright/i);
    assert.equal(fs.readFileSync(agyExplicit.state_file, "utf8"), expTrackerBefore);

    await tools.route_wave.run({ run_id: agyExplicit.run_id, candidates: ["T-1"] });
    const agyExpLane = await tools.assign_lane_iteration.run({ run_id: agyExplicit.run_id, task_id: "T-1" });
    assert.equal(parseShellArgValue(agyExpLane.command, "--executor-lane"), "agy");
    assert.ok(parseShellArgValue(agyExpLane.command, "--qa-mcp-config"));

    const repoRefExp = makeRepo(env.root, "qa-ref-repin-exp", { stateDir: env.stateDir });
    const refExpPlan = path.join(env.root, "qa-ref-repin-exp.plan.md");
    write(refExpPlan, [
      "# fixture plan",
      "> Status: APPROVED by user on 2026-11-20",
      "",
      "## Steps",
      "",
      "1. **Reference oracle.**",
      "   Files: `ref/impl.mjs`, `ref/harness.test.mjs`",
      "   Depends on: none",
      "2. **Ordinary step.**",
      "   Files: `src/f2.txt`",
      "   Depends on: step 1",
      "",
      "## Reference oracles",
      "",
      "- AC-1: reference step 1; files `ref/impl.mjs`, `ref/harness.test.mjs`; corpus `ref/corpus/`; interface `f(x)`",
      "",
      "## AC trace table",
      "",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 2 | [behavioral_test] [new] `node ref/harness.test.mjs` |",
      "",
    ].join("\n"));
    const refClaims = ["AC-1", "T-1"];
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(refClaims),
    });
    const refExpRun = await createNewRulesBuild(tools, env.root, {
      name: "qa-ref-repin-exp",
      repo: repoRefExp,
      plan: refExpPlan,
      runtime: runtimeFor(refClaims),
      params: {
        executor: "agy",
        attester: "codex",
        qa_mcp_servers: { playwright: IDENTICAL_PLAYWRIGHT },
      },
    });
    await tools.route_wave.run({ run_id: refExpRun.run_id, candidates: ["T-1"] });
    const refLaneRunning = await tools.assign_lane_iteration.run({ run_id: refExpRun.run_id, task_id: "T-1" });
    assert.equal(parseShellArgValue(refLaneRunning.command, "--executor-lane"), "codex");

    const switchWhileRunning = await tools.set_run_executor.run({
      run_id: refExpRun.run_id,
      executor: "agy",
      attester: "muse",
      repin_lanes: true,
      reason: "running reference lane is not repinnable",
    });
    assert.equal(switchWhileRunning.changed, true);
    assert.equal(switchWhileRunning.repinned_lanes.length, 0);

    await tools.set_run_executor.run({
      run_id: refExpRun.run_id,
      executor: "agy",
      attester: "codex",
      reason: "restore codex attester",
    });
    await tools.reset_lane.run({ run_id: refExpRun.run_id, lane_id: refLaneRunning.lane_id });

    const switchNoRepin = await tools.set_run_executor.run({
      run_id: refExpRun.run_id,
      executor: "agy",
      attester: "muse",
      repin_lanes: false,
      reason: "attester switch without repinning idle reference lane",
    });
    assert.equal(switchNoRepin.changed, true);
    assert.equal(read(refExpRun.state_file).lanes.find((l) => l.id === refLaneRunning.lane_id).executor, "codex");

    const refBeforeMuseRepin = fs.readFileSync(refExpRun.state_file, "utf8");
    const errRefMuseRepin = await refusedCall(() => tools.set_run_executor.run({
      run_id: refExpRun.run_id,
      executor: "agy",
      attester: "muse",
      repin_lanes: true,
      reason: "refuse repinning idle reference lane onto muse with explicit qa",
    }));
    assert.match(errRefMuseRepin, /explicit qa_mcp_servers.*playwright/i);
    assert.equal(fs.readFileSync(refExpRun.state_file, "utf8"), refBeforeMuseRepin);

    const nonMuseRepin = await tools.set_run_executor.run({
      run_id: refExpRun.run_id,
      executor: "claude",
      attester: "codex",
      repin_lanes: true,
      reason: "non-muse switch with repin succeeds despite explicit qa",
    });
    assert.equal(nonMuseRepin.changed, true);
    assert.equal(read(refExpRun.state_file).executor, "claude");

    const repoEmpty = makeRepo(env.root, "qa-empty", { stateDir: env.stateDir });
    const emptyRun = await createNewRulesBuild(tools, env.root, {
      name: "qa-empty",
      repo: repoEmpty,
      plan_opts: { steps: 1 },
      params: { executor: "muse", attester: "codex", qa_mcp_servers: {} },
    });
    assert.deepEqual(read(emptyRun.state_file).qa_mcp_servers_explicit, []);

    const repoRemoved = makeRepo(env.root, "qa-removed", { stateDir: env.stateDir });
    const removedRun = await createNewRulesBuild(tools, env.root, {
      name: "qa-removed",
      repo: repoRemoved,
      plan_opts: { steps: 1 },
      params: { executor: "muse", attester: "codex", qa_mcp_servers: { playwright: null } },
    });
    assert.deepEqual(read(removedRun.state_file).qa_mcp_servers, {});

    const repoLegacyProv = makeRepo(env.root, "qa-legacy-prov", { stateDir: env.stateDir });
    const legProvRun = await createNewRulesBuild(tools, env.root, {
      name: "qa-legacy-prov",
      repo: repoLegacyProv,
      plan_opts: { steps: 1 },
      params: { executor: "agy", attester: "codex", qa_mcp_servers: undefined },
    });
    const stripped = read(legProvRun.state_file);
    delete stripped.qa_mcp_servers_explicit;
    write(legProvRun.state_file, stripped);
    const strippedBefore = fs.readFileSync(legProvRun.state_file, "utf8");

    const errAmbSwitch = await refusedCall(() => tools.set_run_executor.run({
      run_id: legProvRun.run_id,
      executor: "muse",
      reason: "switch legacy run without provenance",
    }));
    assert.match(errAmbSwitch, /provenance.*fresh configuration/i);
    assert.equal(fs.readFileSync(legProvRun.state_file, "utf8"), strippedBefore);

    await tools.route_wave.run({ run_id: legProvRun.run_id, candidates: ["T-1"] });
    const forcedMuse = read(legProvRun.state_file);
    forcedMuse.executor = "muse";
    write(legProvRun.state_file, forcedMuse);
    const forcedBefore = fs.readFileSync(legProvRun.state_file, "utf8");
    const errAmbAssign = await refusedCall(() => tools.assign_lane_iteration.run({ run_id: legProvRun.run_id, task_id: "T-1" }));
    assert.match(errAmbAssign, /provenance.*fresh configuration/i);
    assert.equal(fs.readFileSync(legProvRun.state_file, "utf8"), forcedBefore);

    const clearedLegacy = read(legProvRun.state_file);
    clearedLegacy.qa_mcp_servers = {};
    write(legProvRun.state_file, clearedLegacy);
    const okLegacyAssign = await tools.assign_lane_iteration.run({ run_id: legProvRun.run_id, task_id: "T-1" });
    assert.equal(parseShellArgValue(okLegacyAssign.command, "--executor-lane"), "muse");
  });

  test("workspace persistence path tracks QA MCP provenance and enforces Muse rules", async () => {
    clearSettingsFile();
    const { ws } = makeWorkspace(env.root, "qa-ws", ["a", "b"], { stateDir: env.stateDir });
    const wsPlan = writePlan(env.root, "qa-ws-plan", { steps: 2, repos: ["a", "b"] });
    const wsRuntime = {
      checks: {
        "AC-1": { service: "web-a", argv: ["echo", "AC-1: ok"], expected: "AC-1: ok", observation: "AC-1 holds" },
        "AC-2": { service: "web-b", argv: ["echo", "AC-2: ok"], expected: "AC-2: ok", observation: "AC-2 holds" },
      },
    };
    dock.setControl({
      model: { services: { "web-a": { build: { context: "." } }, "web-b": { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 2 })),
    });

    const errWsExp = await refused(tools.create_impl_run.run({
      plan_path: wsPlan,
      workspace: ws,
      path_env: process.env.PATH,
      executor: "muse",
      attester: "codex",
      qa_mcp_servers: { playwright: IDENTICAL_PLAYWRIGHT },
      runtime: wsRuntime,
    }));
    assert.match(errWsExp, /explicit qa_mcp_servers.*playwright/i);
    assert.equal(fs.existsSync(path.join(ws, ".spec-ralph", "state.json")), false);

    const wsRun = await createNewRulesBuild(tools, env.root, {
      name: "qa-ws-run",
      workspace: ws,
      plan: wsPlan,
      plan_opts: { steps: 2, repos: ["a", "b"] },
      runtime: wsRuntime,
      params: {
        executor: "agy",
        attester: "codex",
        qa_mcp_servers: undefined,
      },
    });
    const wsTracker = read(wsRun.state_file);
    assert.ok(wsTracker.qa_mcp_servers.playwright);
    assert.deepEqual(wsTracker.qa_mcp_servers_explicit, []);

    await tools.set_run_executor.run({
      run_id: wsRun.run_id,
      executor: "muse",
      executor_model: "muse-spark-1.3",
      reason: "switch workspace run to muse",
    });
    await tools.route_wave.run({ run_id: wsRun.run_id, candidates: ["T-1"] });
    const wsLane = await tools.assign_lane_iteration.run({ run_id: wsRun.run_id, task_id: "T-1" });
    assert.equal(parseShellArgValue(wsLane.command, "--executor-lane"), "muse");
    assert.equal(parseShellArgValue(wsLane.command, "--qa-mcp-config"), null);
    assert.doesNotMatch(fs.readFileSync(wsLane.prompt_file, "utf8"), /MCP servers for this lane/);
  });
});

describe("Failure sweep: missing menu, invalid effort, conflicting vendor, invalid visual choice, and passing control", () => {
  test("exercises every failure branch and successful control, asserting each branch ran", async () => {
    clearSettingsFile();
    const counts = {
      missing_menu: 0,
      invalid_effort: 0,
      conflicting_vendor: 0,
      invalid_visual: 0,
      passing_control: 0,
    };

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 1 })),
    });
    const repo = makeRepo(env.root, "sweep-repo", { stateDir: env.stateDir });
    const plan = writePlan(env.root, "sweep-plan", { steps: 1 });
    const baseCall = {
      plan_path: plan,
      repo,
      path_env: process.env.PATH,
      runtime: runtimeFor(claimsOf({ steps: 1 })),
      qa_mcp_servers: { playwright: null },
    };

    const menuNoMuse = defaultMenu();
    delete menuNoMuse.muse;
    const errMenu = await refused(tools.create_impl_run.run({
      ...baseCall,
      executor: "muse",
      attester: "codex",
      routing: "live",
      routing_menu: menuNoMuse,
    }));
    assert.match(errMenu, /routing_menu\.muse: missing tier list/);
    counts.missing_menu++;

    const errEffort = await refused(tools.create_impl_run.run({
      ...baseCall,
      executor: "muse",
      attester: "codex",
      executor_effort: "not-a-real-effort",
    }));
    assert.match(errEffort, /executor_effort.*muse/);
    counts.invalid_effort++;

    const errConflict = await refused(tools.create_impl_run.run({
      ...baseCall,
      executor: "muse",
      attester: "muse",
    }));
    assert.match(errConflict, /same vendor/i);
    counts.conflicting_vendor++;

    const errVisual = await refused(tools.create_impl_run.run({
      ...baseCall,
      executor: "muse",
      attester: "codex",
      visual_provider: "muse",
    }));
    assert.match(errVisual, /visual_provider must be one of claude\|codex\|agy/);
    counts.invalid_visual++;

    const okRun = await createNewRulesBuild(tools, env.root, {
      name: "sweep-control",
      repo,
      plan,
      plan_opts: { steps: 1 },
      params: {
        executor: "muse",
        executor_model: "muse-spark-1.3",
        executor_effort: "high",
        attester: "codex",
      },
    });
    assert.equal(okRun.executor, "muse");
    assert.equal(okRun.executor_model, "muse-spark-1.3");
    assert.equal(okRun.attester, "codex");
    counts.passing_control++;

    assert.deepEqual(counts, {
      missing_menu: 1,
      invalid_effort: 1,
      conflicting_vendor: 1,
      invalid_visual: 1,
      passing_control: 1,
    });
  });
});
