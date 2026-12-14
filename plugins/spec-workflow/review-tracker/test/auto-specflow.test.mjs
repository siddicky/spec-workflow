// Verifies --auto Spec-Flow mode across settings CLI, tracker persistence/safety, and skill contracts (including spec-environment):
// 1. spec-settings.mjs set auto on|off, unset auto, args --stage flow|environment|plan|build.
// 2. create_run & create_impl_run accept and echo auto: boolean (and refuse non-boolean); auto never weakens human-word gates.
// 3. Skill contracts: spec-flow, spec-environment, spec-ralplan, spec-ralph wire --auto cleanly while spec-interview stays strictly interactive.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const RT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILLS = path.resolve(RT, "..", "skills");
const SETTINGS_SCRIPT = path.join(RT, "bin", "spec-settings.mjs");
const PATH_ENV = process.env.PATH || "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";

let serverCounter = 0;
async function loadServer(env) {
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_REX = "0";
  const mod = await import(`../server/review-tracker.mjs?auto=${++serverCounter}`);
  mod.setLegacyRules(true);
  return mod;
}

function runSettings(settingsFile, args) {
  return spawnSync(process.execPath, [SETTINGS_SCRIPT, ...args], {
    env: { ...process.env, SPEC_WORKFLOW_SETTINGS: settingsFile },
    encoding: "utf8",
  });
}

test("spec-settings manages auto flag and --stage flow|environment|plan|build args cleanly", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-settings-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sf = path.join(dir, "settings.json");

  // Default: auto off
  assert.deepEqual(JSON.parse(runSettings(sf, ["args", "--stage", "flow"]).stdout), { auto: false });
  assert.deepEqual(JSON.parse(runSettings(sf, ["args", "--stage", "environment"]).stdout), { auto: false });
  assert.deepEqual(JSON.parse(runSettings(sf, ["args"]).stdout), {});

  // set auto on
  const r1 = runSettings(sf, ["set", "auto", "on"]);
  assert.equal(r1.status, 0, r1.stderr);
  assert.deepEqual(JSON.parse(runSettings(sf, ["args", "--stage", "flow"]).stdout), { auto: true });
  assert.deepEqual(JSON.parse(runSettings(sf, ["args", "--stage", "environment"]).stdout), { auto: true });
  assert.deepEqual(JSON.parse(runSettings(sf, ["args", "--stage", "plan"]).stdout), { auto: true });
  assert.deepEqual(JSON.parse(runSettings(sf, ["args", "--stage", "build"]).stdout), { auto: true });

  // set auto off & unset auto
  assert.equal(runSettings(sf, ["set", "auto", "off"]).status, 0);
  assert.deepEqual(JSON.parse(runSettings(sf, ["args", "--stage", "flow"]).stdout), { auto: false });
  assert.equal(runSettings(sf, ["unset", "auto"]).status, 0);
  assert.deepEqual(JSON.parse(runSettings(sf, ["args"]).stdout), {});

  // Invalid value refused
  assert.equal(runSettings(sf, ["set", "auto", "maybe"]).status, 1);
});

test("create_run and create_impl_run persist and echo auto: boolean without bypassing human-decision guards", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "auto-tracker-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  fs.mkdirSync(repo, { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
  spawnSync("git", ["config", "user.name", "Test"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "check.sh"), "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(repo, "check.sh"), 0o755);
  spawnSync("git", ["add", "."], { cwd: repo });
  spawnSync("git", ["commit", "-q", "-m", "base"], { cwd: repo });

  const planPath = path.join(repo, ".claude", "specs", "auto-demo.plan.md");
  fs.mkdirSync(path.dirname(planPath), { recursive: true });
  fs.writeFileSync(planPath, `# Plan: Auto Demo
> Status: APPROVED by user on 2026-12-14

## Steps
1. Demo step
   Depends on: none
   Files: \`check.sh\`
   Builds on: \`check.sh\`
   Acceptance condition: check passes.
   Falsifying example: check fails.

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh check.sh\` |

## Pins
- P-1.1 check exits 0

## Verification
- \`sh check.sh\`
`);

  const { tools } = await loadServer({
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
    REVIEW_TRACKER_NO_FSYNC: "1",
    SPEC_WORKFLOW_SETTINGS: path.join(root, "no-settings.json"),
  });

  // Non-boolean auto refused on create_run and create_impl_run
  assert.throws(
    () => tools.create_run.run({ name: "bad-auto", lanes: ["codex"], base_dir: path.join(root, "r-bad"), auto: "yes" }),
    /auto must be a boolean/,
  );
  await assert.rejects(
    tools.create_impl_run.run({ plan_path: planPath, repo, path_env: PATH_ENV, auto: "yes" }),
    /auto must be a boolean/,
  );

  // create_run persists and echoes auto: true in create_run, status, and get_run
  const rev = tools.create_run.run({
    name: "auto-rev",
    lanes: ["codex"],
    base_dir: path.join(root, "r-ok"),
    routing: "off",
    auto: true,
  });
  assert.equal(rev.auto, true);
  assert.equal(tools.status.run({ run_id: rev.run_id }).auto, true);
  assert.equal(tools.get_run.run({ run_id: rev.run_id }).auto, true);

  // auto: true never weakens HELD gates or human-decision guards (adjudicating INVALID without note/evidence still fails)
  const f = tools.ledger_add.run({
    run_id: rev.run_id,
    lane: "codex",
    severity: "MAJOR",
    description: "Unresolved bug blocking gate",
    ref: "plan.md:10",
    scope_kind: "requirement",
    scope_ref: "AC-1",
    trigger: "normal run",
    consequence: "wrong output",
    evidence: "observed mismatch in plan.md:10",
  });
  assert.equal(tools.gate_status.run({ run_id: rev.run_id }).gate, "HELD", "auto: true review run stays HELD on open MAJOR");
  assert.throws(
    () => tools.adjudicate.run({ run_id: rev.run_id, finding_id: f.id, disposition: "ADJUDICATED-INVALID", user_decision: "   " }),
    /user_decision/,
    "auto: true still rejects blank user_decision",
  );
  assert.throws(
    () => tools.adjudicate.run({ run_id: rev.run_id, finding_id: f.id, disposition: "ADOPTED" }),
    /evidence|corroborat/i,
    "auto: true still refuses uncorroborated MAJOR adoption without evidence",
  );
  tools.close_run.run({ run_id: rev.run_id, reason: "audit test" });

  // Explicit auto: false overrides saved auto: true in settings.json
  const savedAutoSettings = path.join(root, "saved-auto-on.json");
  fs.writeFileSync(savedAutoSettings, JSON.stringify({ auto: true }));
  assert.deepEqual(JSON.parse(runSettings(savedAutoSettings, ["args", "--stage", "flow"]).stdout), { auto: true });
  const revExplicitOff = tools.create_run.run({
    name: "auto-rev-off",
    lanes: ["codex"],
    base_dir: path.join(root, "r-off"),
    routing: "off",
    auto: false,
  });
  assert.equal(revExplicitOff.auto, false);
  tools.close_run.run({ run_id: revExplicitOff.run_id, reason: "audit test" });

  // create_impl_run persists and echoes auto: true in summary, impl_status, and report.md
  const impl = await tools.create_impl_run.run({
    plan_path: planPath,
    repo,
    path_env: PATH_ENV,
    routing: "off",
    auto: true,
  });
  assert.equal(impl.auto, true);
  assert.equal(tools.impl_status.run({ run_id: impl.run_id }).auto, true);
  const closed = await tools.close_impl_run.run({ run_id: impl.run_id, outcome: "aborted", reason: "audit test" });
  const report = fs.readFileSync(closed.report, "utf8");
  assert.match(report, /- auto: true/);
  // list_runs advertises capabilities so skills detect stale servers lacking PR #77 features
  const listed = tools.list_runs.run({});
  assert.ok(Array.isArray(listed.capabilities), "list_runs exposes capabilities array");
  for (const cap of ["json_model_catalog", "effort_only_routing", "visual_verification_routing", "auto_mode_audit"]) {
    assert.ok(listed.capabilities.includes(cap), `list_runs.capabilities includes ${cap}`);
  }
});

test("skill contracts enforce --auto/--no-auto forwarding, unified environment preconditions, and capability guards", () => {
  const flow = fs.readFileSync(path.join(SKILLS, "spec-flow", "SKILL.md"), "utf8");
  const envSkill = fs.readFileSync(path.join(SKILLS, "spec-environment", "SKILL.md"), "utf8");
  const ralplan = fs.readFileSync(path.join(SKILLS, "spec-ralplan", "SKILL.md"), "utf8");
  const ralph = fs.readFileSync(path.join(SKILLS, "spec-ralph", "SKILL.md"), "utf8");
  const interview = fs.readFileSync(path.join(SKILLS, "spec-interview", "SKILL.md"), "utf8");

  assert.match(flow, /\[--auto \| --no-auto\]/);
  assert.match(flow, /Always forward the resolved flag .*--no-auto/);
  assert.match(flow, /Stage 1 \(`spec-interview`\) are always interactive with the human/);
  assert.match(flow, /Create the recipe \(Recommended\)/);
  assert.match(flow, /\/spec-environment .* --auto/);
  assert.match(flow, /only when.*sole blocker/s);
  assert.match(flow, /HELD`-gate overrides/);
  assert.match(flow, /capabilities.*effort_only_routing.*visual_verification_routing.*auto_mode_audit/s);

  assert.match(envSkill, /\[--auto \| --no-auto\]/);
  assert.match(envSkill, /--no-auto.*overrides a saved `auto: true`/);
  assert.match(envSkill, /Write it \(Recommended\)/);
  assert.match(envSkill, /spec-settings\.mjs args --stage environment/);
  assert.match(envSkill, /check --trial --expect <sha8> --approve/);
  assert.match(envSkill, /never run `approve-environment\.mjs`/i);

  assert.match(ralplan, /\[--auto \| --no-auto\]/);
  assert.match(ralplan, /--no-auto.*overrides a saved `auto: true`/);
  assert.match(ralplan, /capabilities.*effort_only_routing.*auto_mode_audit/s);
  assert.match(ralplan, /auto-approved via --auto; gate OPEN/);
  assert.match(ralplan, /always pause and ask the operator even under `--auto`/);

  assert.match(ralph, /\[--auto \| --no-auto\]/);
  assert.match(ralph, /--no-auto.*overrides a saved `auto: true`/);
  assert.match(ralph, /capabilities.*effort_only_routing.*visual_verification_routing.*auto_mode_audit/s);
  assert.match(ralph, /does not echo `reachability_rules: true`, `visual_provider`, `visual_model`/);
  assert.match(ralph, /model-config\.mjs visual/);
  assert.match(ralph, /Never fabricate `unprovable`/);

  // spec-interview must never advertise --auto
  assert.doesNotMatch(interview, /--auto/);
});
