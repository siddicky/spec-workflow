// Regression tests for PR #77 Codex review MAJOR findings #1, #4, and #5:
// 1. Pre-PR open runs with legacy routing.menu (executor_vendor + per-tier model) keep routing and open wave gates cleanly.
// 2. Redacted snapshots (state: null) preserve role so replayDecision agrees 100% for attest and propose turns.
// 3. validateMenu rejects descending effort ladders and unrecognized custom models bound to codex with "ultra",
//    and effortOf never emits an unsupported effort for a vendor.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  decide,
  defaultMenu,
  effortOf,
  migrateLegacyMenu,
  replayDecision,
  replayDifferences,
  validateMenu,
} from "../server/router.mjs";
import { MODELS_JSON_PATH, resolveModelForEffort } from "../server/model-config.mjs";
import { resetRouting, setFake, validAnswers, validRequest } from "./routing-fixtures.mjs";

const RT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PATH_ENV = process.env.PATH || "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";

let serverCounter = 0;
async function loadServer(env, t) {
  const prevSpecRouting = process.env.SPEC_ROUTING;
  delete process.env.SPEC_ROUTING;
  if (t) {
    t.after(() => {
      if (prevSpecRouting === undefined) delete process.env.SPEC_ROUTING;
      else process.env.SPEC_ROUTING = prevSpecRouting;
    });
  }
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_REX = "0";
  const mod = await import(`../server/review-tracker.mjs?pr77=${++serverCounter}`);
  mod.setLegacyRules(true);
  return mod;
}

function git(dir, args) {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(dir, "app.mjs"), "export const ok = 1;\n");
  fs.writeFileSync(path.join(dir, "check.sh"), "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(dir, "check.sh"), 0o755);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-q", "-m", "base"]);
}

test("MAJOR #1: pre-PR open build run with legacy routing.menu keeps routing and opens wave gate cleanly", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pr77-legacy-open-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  makeRepo(repo);

  const planPath = path.join(repo, ".claude", "specs", "legacy-open.plan.md");
  fs.mkdirSync(path.dirname(planPath), { recursive: true });
  fs.writeFileSync(planPath, `# Plan: Legacy Open Run
> Status: APPROVED by user on 2026-12-14

## Steps
1. Update app
   Depends on: none
   Files: \`app.mjs\`
   Builds on: \`app.mjs\`
   Acceptance condition: check passes.
   Falsifying example: check fails.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |

## Pins
- P-1.1 app passes

## Verification
- \`sh check.sh\`
`);

  const env = {
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
    REVIEW_TRACKER_NO_FSYNC: "1",
    REVIEW_TRACKER_JEV_FAKE: "1",
    REVIEW_TRACKER_ROUTING_FAKE: JSON.stringify({
      complexity: 0, capability: 0, deep: 0.1, stakes: 0.1, confidence: 0.9,
    }),
    SPEC_WORKFLOW_SETTINGS: path.join(root, "no-settings.json"),
  };
  const { tools } = await loadServer(env, t);
  const created = await tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: PATH_ENV,
    routing: "live",
  });

  // Rewrite on-disk tracker.json to simulate a pre-PR open run with legacy menu (executor_vendor + per-tier model + descending opus fallback)
  const trackerPath = path.join(repo, ".spec-ralph", "tracker.json");
  const raw = JSON.parse(fs.readFileSync(trackerPath, "utf8"));
  raw.routing.menu = {
    claude: [
      { tier: "quick", model: "claude-haiku-4-5", effort: "low" },
      { tier: "standard", model: "claude-sonnet-4-6", effort: "high" },
      { tier: "high", model: "claude-opus-4-7", effort: "medium" },
    ],
    codex: [
      { tier: "quick", model: "gpt-5.4-mini", effort: "low" },
      { tier: "standard", model: "gpt-5.4", effort: "medium" },
      { tier: "high", model: "gpt-5.4", effort: "high" },
    ],
    executor_vendor: { quick: "claude", standard: "claude", high: "claude" },
  };
  fs.writeFileSync(trackerPath, JSON.stringify(raw, null, 2));

  // Resume run -> must resume cleanly without refusing legacy saved menu
  const resumed = await tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: PATH_ENV,
  });
  assert.equal(resumed.resumed, true);

  await tools.route_wave.run({ run_id: created.run_id, candidates: [{ task_id: "T-1" }] });
  const assigned = tools.assign_lane_iteration.run({ run_id: created.run_id, task_id: "T-1" });
  const afterAssign = JSON.parse(fs.readFileSync(trackerPath, "utf8"));
  assert.equal(afterAssign.routing.decisions.length, 1);
  assert.equal(afterAssign.routing.decisions[0].fallback ?? null, null, `legacy open run must route cleanly, got ${afterAssign.routing.decisions[0].fallback} (${afterAssign.routing.decisions[0].invalid_field})`);
  assert.ok(afterAssign.routing.decisions[0].routed?.effort, "legacy open run produced routed effort");

  // Complete lane + merge + open_wave_gate -> must migrate legacy menu and open gate without throwing
  git(repo, ["worktree", "add", "-b", assigned.branch, assigned.worktree, created.base_sha]);
  fs.writeFileSync(path.join(assigned.worktree, "app.mjs"), "export const ok = 2;\n");
  git(assigned.worktree, ["add", "."]);
  git(assigned.worktree, ["commit", "-q", "-m", "edit"]);
  const head = git(assigned.worktree, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(assigned.out_dir, "result.json"), JSON.stringify({
    iter: 1, base_sha: created.base_sha, head_sha: head, diff_base: created.base_sha,
    executor_exit: 0, all_passed: true,
    checks: [{ ac: "AC-1", cmd: "sh check.sh", exit: 0, passed: true }],
    changed_files: ["app.mjs"], test_files_changed: { added: [], modified: [], deleted: [] },
  }));
  await tools.record_lane_iteration.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  const att = tools.assign_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  fs.writeFileSync(att.output_file, "ATTEST T-1: FIXED — ok.\n");
  await tools.record_lane_attest.run({ run_id: created.run_id, lane_id: assigned.lane_id });
  const merge = tools.assign_wave_merge.run({ run_id: created.run_id });
  git(repo, ["branch", "-f", created.integration_branch, head]);
  fs.writeFileSync(merge.result_path, JSON.stringify({
    wave: 1, head_sha: head, merged: [{ lane: assigned.lane_id, branch: assigned.branch, sha: head }],
    changed_paths: ["app.mjs"], conflicts: [], all_checks_passed: true, merge_checks: [],
    verification: [{ cmd: "sh check.sh", exit: 0, passed: true }],
  }));
  await tools.record_wave_merge.run({ run_id: created.run_id });

  const gate = await tools.open_wave_gate.run({ run_id: created.run_id });
  assert.ok(gate.gate_run_id, "open_wave_gate succeeded on resumed legacy run");
  const migrated = migrateLegacyMenu(raw.routing.menu);
  assert.equal(validateMenu(migrated).ok, true, "migrated legacy menu passes strict effort-only validation");
});

test("MAJOR #4: redacted snapshots (state: null) preserve role and replay identically for new and resumed legacy-menu attest/propose turns", (t) => {
  const savedEnv = {
    SPEC_ROUTING: process.env.SPEC_ROUTING,
    REVIEW_TRACKER_JEV_FAKE: process.env.REVIEW_TRACKER_JEV_FAKE,
    REVIEW_TRACKER_ROUTING_FAKE: process.env.REVIEW_TRACKER_ROUTING_FAKE,
  };
  t.after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  resetRouting();
  setFake({ raw_answers: validAnswers({ complexity: { score: 0 }, capability_deserved: { score: 0 }, needs_deep_reasoning: { noul: 0.05 }, touches_stakes: { noul: 0.05 } }) });

  const menu = defaultMenu();
  const legacyMenu = {
    claude: [
      { tier: "quick", model: "claude-haiku-4-5", effort: "low" },
      { tier: "standard", model: "claude-sonnet-4-6", effort: "medium" },
      { tier: "high", model: "claude-opus-4-7", effort: "high" },
    ],
    codex: [
      { tier: "quick", model: "gpt-5.4-mini", effort: "low" },
      { tier: "standard", model: "gpt-5.4", effort: "medium" },
      { tier: "high", model: "gpt-5.4", effort: "high" },
    ],
    executor_vendor: { quick: "claude", standard: "claude", high: "claude" },
  };

  for (const point of ["plan_review", "gate"]) {
    for (const role of ["attest", "propose", "verify"]) {
      const req = validRequest(point, {
        role,
        state: { role },
        fixed: { vendor: "codex", model: "gpt-6.3-astra", effort: "high", tier: null },
        menu,
        ceiling: "high",
      });
      const dec = decide(req);
      assert.equal(dec.fallback ?? null, null, `${point}/${role}: ${dec.fallback} (${dec.invalid_field})`);
      assert.equal(dec.role, role);
      if (role === "attest") {
        assert.equal(dec.routed?.tier, "quick", `${point}/attest without review floor routes to quick`);
      } else if (role === "verify") {
        assert.equal(dec.routed?.tier, "standard", `${point}/verify keeps review floor standard`);
      }

      // Redact exactly as bin/routing.mjs snapshot does
      const redacted = { ...dec, state: null };
      const replayed = replayDecision(redacted, null, { menu, ceiling: "high" });
      assert.deepEqual(replayDifferences(redacted, replayed), [], `${point}/${role} replayDifferences must be empty after snapshot redaction`);
      assert.equal(replayed.routed?.tier, dec.routed?.tier, `${point}/${role} tier matches after snapshot redaction`);
      assert.deepEqual(replayed.routed, dec.routed, `${point}/${role} routed matches after snapshot redaction`);
      assert.deepEqual(replayed.ran, dec.ran, `${point}/${role} ran matches after snapshot redaction`);
      assert.equal(replayed.fallback ?? null, dec.fallback ?? null, `${point}/${role} fallback matches after snapshot redaction`);
    }

    // Resumed legacy-menu aux attestation persists top-level role and replays identically (even after snapshot redaction)
    const legReq = validRequest(point, {
      role: "attest",
      state: { role: "attest" },
      fixed: { vendor: "codex", model: "gpt-5.4", effort: "high", tier: null },
      menu: legacyMenu,
      ceiling: "high",
      legacy_saved_run: true,
    });
    const legDec = decide(legReq);
    assert.equal(legDec.fallback ?? null, null, `legacy ${point}/attest: ${legDec.fallback} (${legDec.invalid_field})`);
    assert.equal(legDec.role, "attest");
    assert.equal(legDec.routed?.tier, "quick");
    const legRedacted = { ...legDec, state: null };
    const legReplayed = replayDecision(legRedacted, null, { menu: legacyMenu, ceiling: "high" });
    assert.deepEqual(replayDifferences(legRedacted, legReplayed), [], `legacy ${point}/attest must replay identically`);
    assert.equal(legReplayed.routed?.tier, "quick");

    // Older pre-PR legacy record without top-level `role` retains historical point-based replay floor (standard)
    const historical = { ...legRedacted };
    delete historical.role;
    const histReplayed = replayDecision(historical, null, { menu: legacyMenu, ceiling: "high" });
    assert.equal(histReplayed.routed?.tier, "standard");
  }
});

test("MAJOR #5: validateMenu rejects descending ladders and unsupported bound-vendor efforts, and effortOf never emits unsupported effort", async (t) => {
  // 1. Descending provider ladder rejected
  const descProvider = defaultMenu();
  descProvider.claude = [
    { tier: "quick", effort: "high" },
    { tier: "standard", effort: "medium" },
    { tier: "high", effort: "low" },
  ];
  const r1 = validateMenu(descProvider);
  assert.equal(r1.ok, false);
  assert.match(r1.error, /nondecreasing/);

  // 2. Descending per-model ladder rejected
  const descModel = defaultMenu();
  descModel.models["gpt-6.1-terra"] = [
    { tier: "quick", effort: "high" },
    { tier: "standard", effort: "low" },
    { tier: "high", effort: "medium" },
  ];
  const r2 = validateMenu(descModel);
  assert.equal(r2.ok, false);
  assert.match(r2.error, /nondecreasing/);

  // 3. Unrecognized custom model with "ultra" bound to codex is rejected by validateMenu + create_impl_run
  const customUltra = defaultMenu();
  customUltra.models["custom-codex-9"] = [
    { tier: "quick", effort: "low" },
    { tier: "standard", effort: "high" },
    { tier: "high", effort: "ultra" },
  ];
  const r3 = validateMenu(customUltra, { modelBindings: [{ vendor: "codex", model: "custom-codex-9" }] });
  assert.equal(r3.ok, false);
  assert.match(r3.error, /effort for codex must be one of/);
  // effortOf also guards against emitting unsupported effort even if called directly
  assert.equal(effortOf(customUltra, "codex", "custom-codex-9", "high"), null);

  // Verify create_impl_run refuses custom-codex-9 with "ultra" at run creation
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pr77-bound-ultra-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  makeRepo(repo);
  const planPath = path.join(repo, ".claude", "specs", "bound-ultra.plan.md");
  fs.mkdirSync(path.dirname(planPath), { recursive: true });
  fs.writeFileSync(planPath, `# Plan: Bound Ultra
> Status: APPROVED by user on 2026-12-14

## Steps
1. Update app
   Depends on: none
   Files: \`app.mjs\`
   Builds on: \`app.mjs\`
   Acceptance condition: check passes.
   Falsifying example: check fails.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |

## Pins
- P-1.1 app passes

## Verification
- \`sh check.sh\`
`);

  const { tools } = await loadServer({
    REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
    REVIEW_TRACKER_NO_FSYNC: "1",
    SPEC_WORKFLOW_SETTINGS: path.join(root, "no-settings.json"),
  });
  await assert.rejects(
    tools.create_impl_run.run({
      plan_path: planPath,
      repo,
      path_env: PATH_ENV,
      routing: "live",
      attester_model: "custom-codex-9",
      routing_menu: customUltra,
    }),
    /effort for codex must be one of/,
  );

  // 4. Unordered AGY effort_suffixed_families clamps by rank (never drops to array-last "low")
  const unorderedCat = JSON.parse(fs.readFileSync(MODELS_JSON_PATH, "utf8"));
  unorderedCat.providers.agy.effort_suffixed_families["gemini-4-unordered"] = ["high", "xhigh", "low"];
  const unorderedPath = path.join(root, "unordered-models.json");
  fs.writeFileSync(unorderedPath, JSON.stringify(unorderedCat, null, 2));
  const clamped = resolveModelForEffort("agy", "gemini-4-unordered", "max", { SPEC_WORKFLOW_MODELS: unorderedPath });
  assert.deepEqual(clamped, { model: "gemini-4-unordered-xhigh", effort: "xhigh" });
});
