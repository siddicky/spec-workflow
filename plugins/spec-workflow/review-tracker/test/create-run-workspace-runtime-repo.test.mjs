import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot, makeWorkspace, installFakeDocker, write, read, git, planText } from "./helpers/realign.mjs";

// A single-repo plan (no `## Repos`) reviewed from a workspace: runtime_repo names its repo, and the review baseline is that
// repo alone. Before, the baseline took every repo of the workspace, so an unrelated repo holding an untracked nested repo
// refused the run ("snapshot requires checked-in files at <dir>").
const setup = () => {
  const root = tmpRoot("rt-ws-runtime-repo-");
  const stateDir = path.join(root, "state");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  const { ws, repos } = makeWorkspace(root, "workspace", ["alpha", "beta"], { stateDir });
  // beta holds an untracked nested repo: git lists it as one directory entry, which the snapshot refuses
  const nested = path.join(repos.beta, "vendor-tool");
  fs.mkdirSync(nested, { recursive: true });
  git(nested, "init", "-q");
  write(path.join(nested, "x.txt"), "x");
  installFakeDocker(root, { model: { services: { "web-alpha": { build: { context: "alpha" } } } } });
  const plan = path.join(ws, ".claude", "specs", "single.plan.md");
  write(plan, planText({ steps: 1 }));
  const snapshot = createHash("sha256").update(fs.readFileSync(plan)).digest("hex");
  const baseDir = path.join(ws, ".spec-ralph", "reviews", "single");
  return { ws, repos, plan, snapshot, baseDir };
};

const params = ({ ws, plan, snapshot, baseDir }, extra = {}) => ({
  name: "single-repo plan in a workspace",
  workspace: ws,
  base_dir: baseDir,
  artifact_path: plan,
  snapshot,
  lanes: ["codex", "claude-blind"],
  runtime: {},
  confirmation_scope: "full",
  review_contract_version: 0,
  ...extra,
});

test("create_run with workspace and runtime_repo reviews that repo alone when the plan has no ## Repos", async () => {
  const ctx = setup();
  const { tools } = await import("../server/review-tracker.mjs");

  // without runtime_repo the baseline still spans the workspace, and beta's nested repo refuses it
  await assert.rejects(async () => tools.create_run.run(params(ctx)), /snapshot requires checked-in files at vendor-tool/);

  // runtime_repo outside the workspace is refused, naming both
  const outside = path.join(path.dirname(ctx.ws), "outside");
  fs.mkdirSync(outside, { recursive: true });
  git(outside, "init", "-q");
  await assert.rejects(async () => tools.create_run.run(params(ctx, { runtime_repo: outside })), /is not a repo of the workspace/);

  const created = await tools.create_run.run(params(ctx, { runtime_repo: ctx.repos.alpha }));
  const state = read(path.join(ctx.baseDir, "review-run", "tracker.json"));
  assert.deepEqual(state.runtime_baseline.repos.map((r) => r.alias), ["alpha"]);
  assert.deepEqual(Object.keys(state.runtime_baseline.baseline.heads), ["alpha"]);
  await tools.close_run.run({ run_id: created.run_id, reason: "test" });
});

test("every skeleton handed out is also written to the run's c<N>/skeletons/<lane>.md", async () => {
  const ctx = setup();
  const { tools } = await import("../server/review-tracker.mjs");
  const created = await tools.create_run.run(params(ctx, { runtime_repo: ctx.repos.alpha, skeleton_stage: "ralplan" }));
  for (const [lane, info] of Object.entries(created.lanes)) {
    assert.equal(info.prompt_skeleton_file, path.join(ctx.baseDir, "review-run", created.run_id, "c1", "skeletons", `${lane}.md`));
    assert.equal(fs.readFileSync(info.prompt_skeleton_file, "utf8"), info.prompt_skeleton);
  }
  const added = await tools.add_lane.run({ run_id: created.run_id, lane: "claude-fresh", role: "discover" });
  assert.equal(fs.readFileSync(added.prompt_skeleton_file, "utf8"), added.prompt_skeleton);
  await tools.close_run.run({ run_id: created.run_id, reason: "test" });
});

test("a linked worktree snapshots the selected checkout under the registered alias", async () => {
  const ctx = setup();
  const { tools } = await import("../server/review-tracker.mjs");
  const worktree = path.join(ctx.ws, ".worktrees", "alpha-review");
  fs.mkdirSync(path.dirname(worktree));
  git(ctx.repos.alpha, "worktree", "add", "--detach", worktree);
  write(path.join(worktree, "different.txt"), "linked worktree");
  git(worktree, "add", "different.txt");
  git(worktree, "commit", "-qm", "linked checkout source");
  // This nested checkout exists only in the primary worktree.
  const nested = path.join(ctx.repos.alpha, "vendor", "child");
  fs.mkdirSync(nested, { recursive: true });
  git(nested, "init", "-q");
  const marker = path.join(ctx.ws, ".spec-workspace.json");
  write(marker, JSON.stringify({ ...read(marker), repos: { child: "alpha/vendor/child" } }));
  const created = await tools.create_run.run(params(ctx, { runtime_repo: worktree }));
  const state = read(created.tracker_file);
  assert.deepEqual(state.runtime_baseline.repos.map(({ alias, dir }) => [alias, dir]), [["alpha", fs.realpathSync(worktree)]]);
  assert.equal(state.runtime_baseline.baseline.heads.alpha, git(worktree, "rev-parse", "HEAD"));
  await tools.close_run.run({ run_id: created.run_id, reason: "test" });
});

test("close_run persists the evaluated revision and refuses to finalize after a plan edit", async () => {
  const ctx = setup();
  const { tools } = await import("../server/review-tracker.mjs");
  const created = await tools.create_run.run(params(ctx, { runtime: undefined, gate_rule: "consensus" }));
  for (const lane of Object.keys(created.lanes)) {
    const prompt = path.join(ctx.baseDir, `${lane}.prompt.md`);
    write(prompt, "Review this revision");
    const assigned = await tools.assign_task.run({ run_id: created.run_id, lane, prompt_file: prompt });
    write(assigned.output_file, "VERDICT: SHIP\n");
    await tools.record_result.run({ run_id: created.run_id, lane });
  }
  const plan = fs.readFileSync(ctx.plan, "utf8");
  const gate = await tools.gate_status.run({ run_id: created.run_id });
  assert.equal(gate.gate, "OPEN");
  const close = { run_id: created.run_id, reason: "test", expected_snapshot: ctx.snapshot, expected_gate: gate.gate };
  write(ctx.plan, plan + "\n## New requirement\n");
  await assert.rejects(async () => tools.close_run.run(close), /plan changed after gate evaluation/);
  assert.equal(read(created.tracker_file).status, "open");
  write(ctx.plan, plan);
  const result = await tools.close_run.run(close);
  assert.equal(result.gate_at_close.snapshot, ctx.snapshot);
  assert.equal(result.gate_at_close.gate, gate.gate);
  write(ctx.plan, plan + "\n## Review record\n");
  assert.equal(read(created.tracker_file).gate_at_close.gate, gate.gate);
  assert.equal((await tools.status.run({ run_id: created.run_id })).gate_at_close.gate, "OPEN");
});

test("assign_task renders the current skeleton from prompt_values", async () => {
  const ctx = setup();
  const { tools } = await import("../server/review-tracker.mjs");
  const created = await tools.create_run.run(params(ctx, { runtime: undefined, require_skeleton: true }));
  const next = await tools.next_action.run({ run_id: created.run_id });
  const action = next.now.find(({ args }) => args?.lane === "claude-blind");
  assert.match(action.prompt_skeleton, /spec-workflow:skeleton/);
  const prompt_values = Object.fromEntries([...action.prompt_skeleton.matchAll(/\{\{([A-Z_]+)\}\}/g)].map((match) => [match[1], ctx.plan]));
  const result = await tools.assign_task.run({ ...action.args, prompt_values });
  const prompt = fs.readFileSync(result.prompt_file, "utf8");
  assert.match(prompt, /spec-workflow:skeleton/);
  assert.doesNotMatch(prompt, /\{\{[A-Z_]+\}\}/);
});

test("review snapshots require explicit registration and a pinned checkout for a git submodule", async () => {
  const ctx = setup();
  const { tools } = await import("../server/review-tracker.mjs");
  const source = path.join(path.dirname(ctx.ws), "child");
  fs.mkdirSync(source);
  git(source, "init", "-q");
  git(source, "config", "user.email", "fixture@localhost");
  git(source, "config", "user.name", "Fixture");
  write(path.join(source, "child.txt"), "first");
  git(source, "add", ".");
  git(source, "commit", "-qm", "first");
  git(ctx.repos.alpha, "-c", "protocol.file.allow=always", "submodule", "add", source, "vendor/child");
  git(ctx.repos.alpha, "commit", "-qm", "pin child");
  const config = params(ctx, { runtime_repo: ctx.repos.alpha });
  await assert.rejects(async () => tools.create_run.run(config), /submodules need an explicit workspace repo/);
  const marker = path.join(ctx.ws, ".spec-workspace.json");
  write(marker, JSON.stringify({ ...read(marker), repos: { child: "alpha/vendor/child" } }));
  const run = await tools.create_run.run(config);
  const baseline = read(run.tracker_file).runtime_baseline;
  assert.equal(baseline.baseline.heads["alpha/vendor/child"], git(source, "rev-parse", "HEAD"));
  await tools.close_run.run({ run_id: run.run_id, reason: "test" });
  const linked = path.join(ctx.ws, ".worktrees", "linked-review");
  fs.mkdirSync(path.dirname(linked));
  git(ctx.repos.alpha, "worktree", "add", "--detach", linked);
  const linkedConfig = params(ctx, { runtime_repo: linked });
  await assert.rejects(async () => tools.create_run.run(linkedConfig), /initialize registered submodule vendor\/child in the selected checkout/);
  git(linked, "-c", "protocol.file.allow=always", "submodule", "update", "--init", "--", "vendor/child");
  const linkedRun = await tools.create_run.run(linkedConfig);
  const linkedBaseline = read(linkedRun.tracker_file).runtime_baseline;
  assert.equal(linkedBaseline.repos.find(({ alias }) => alias === "child").dir, fs.realpathSync(path.join(linked, "vendor", "child")));
  assert.equal(linkedBaseline.baseline.heads["alpha/vendor/child"], git(source, "rev-parse", "HEAD"));
  await tools.close_run.run({ run_id: linkedRun.run_id, reason: "test" });

  const child = path.join(ctx.repos.alpha, "vendor", "child");
  git(child, "-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "--allow-empty", "-qm", "unrecorded checkout");
  await assert.rejects(async () => tools.create_run.run(config), /must be checked out at its pinned commit/);
});

test("a capped plan review can carry the ledger into a verified cycle-one diff", async () => {
  const ctx = setup();
  const { tools } = await import("../server/review-tracker.mjs");
  const config = params(ctx, {
    runtime: undefined, mode: "adversary", gate_rule: "consensus", convergence_check: true,
    confirmation_scope: "diff", cycle_cap: 1,
    lanes: [{ lane: "codex", role: "verify" }, { lane: "claude-blind", role: "discover" }],
  });
  const prior = await tools.create_run.run(config);
  for (const lane of Object.keys(prior.lanes)) {
    const prompt = path.join(ctx.baseDir, `${lane}.prompt.md`);
    write(prompt, "Review the saved plan");
    const assigned = await tools.assign_task.run({ run_id: prior.run_id, lane, prompt_file: prompt });
    write(assigned.output_file, "VERDICT: FIX-FIRST (1 must-fix)\n");
    await tools.record_result.run({ run_id: prior.run_id, lane });
  }
  await tools.ledger_add.run({ run_id: prior.run_id, lane: "claude-blind", severity: "MAJOR", description: "Fixture must-fix" });
  const close = await tools.close_run.run({ run_id: prior.run_id, reason: "cycle cap reached" });
  assert.equal(close.gate_at_close.gate, "HELD");
  const text = fs.readFileSync(ctx.plan, "utf8");
  write(ctx.plan, text + "\n## Fix\nFixture correction\n");
  const snapshot = createHash("sha256").update(fs.readFileSync(ctx.plan)).digest("hex");
  const followup = await tools.create_run.run({ ...config, snapshot, carry_from: prior.run_id, continue_confirmation: true });
  assert.match(followup.plan_diff_cmd, /diff -u/);
  assert.ok(followup.plan_diff_cmd.includes(ctx.snapshot));
  assert.ok(followup.plan_diff_cmd.includes(snapshot));
  assert.ok(followup.lanes["claude-blind"].prompt_skeleton.includes(followup.plan_diff_cmd));
  assert.deepEqual(followup.carried.open_ids, ["F-001"]);
  const next = await tools.gate_status.run({ run_id: followup.run_id });
  assert.equal(next.gate, "HELD");
  await tools.close_run.run({ run_id: followup.run_id, reason: "fixture cleanup" });
  write(prior.snapshot_copy, "damaged prior copy");
  const unverified = await tools.create_run.run({ ...config, snapshot, carry_from: prior.run_id, continue_confirmation: true });
  assert.equal(unverified.plan_diff_cmd, undefined);
  assert.match(unverified.warnings.join(" "), /full plan/);
});

test("a capped combo review (with an attack lane) also continues into a verified cycle-one diff", async () => {
  const ctx = setup();
  const { tools } = await import("../server/review-tracker.mjs");
  const config = params(ctx, {
    runtime: undefined, mode: "combo", gate_rule: "consensus", convergence_check: true,
    confirmation_scope: "diff", cycle_cap: 1,
    lanes: [{ lane: "codex", role: "verify" }, { lane: "claude-blind", role: "discover" }, { lane: "codex-attack", role: "attack" }],
  });
  const prior = await tools.create_run.run(config);
  for (const lane of Object.keys(prior.lanes)) {
    const prompt = path.join(ctx.baseDir, `${lane}.prompt.md`);
    write(prompt, "Review the saved plan");
    const assigned = await tools.assign_task.run({ run_id: prior.run_id, lane, prompt_file: prompt });
    write(assigned.output_file, lane === "codex-attack" ? "1. attack\n" : "VERDICT: FIX-FIRST (1 must-fix)\n");
    await tools.record_result.run({ run_id: prior.run_id, lane });
  }
  await tools.ledger_add.run({ run_id: prior.run_id, lane: "claude-blind", severity: "MAJOR", description: "Fixture must-fix" });
  const close = await tools.close_run.run({ run_id: prior.run_id, reason: "cycle cap reached" });
  assert.equal(close.gate_at_close.gate, "HELD");
  write(ctx.plan, fs.readFileSync(ctx.plan, "utf8") + "\n## Fix\nFixture correction\n");
  const snapshot = createHash("sha256").update(fs.readFileSync(ctx.plan)).digest("hex");
  const followup = await tools.create_run.run({ ...config, snapshot, carry_from: prior.run_id, continue_confirmation: true });
  assert.equal(followup.warnings, undefined);
  assert.match(followup.plan_diff_cmd, /diff -u/);
  assert.ok(followup.lanes["claude-blind"].prompt_skeleton.includes(followup.plan_diff_cmd));
  await tools.close_run.run({ run_id: followup.run_id, reason: "fixture cleanup" });
});

test("next_action names the exact runtime check before an evidence-gated adjudication", async () => {
  const ctx = setup();
  const { tools } = await import("../server/review-tracker.mjs");
  const created = await tools.create_run.run(params(ctx, { runtime_repo: ctx.repos.alpha, gate_rule: "consensus" }));
  for (const lane of Object.keys(created.lanes)) {
    const prompt = path.join(ctx.baseDir, `${lane}.prompt.md`);
    write(prompt, "Review this revision");
    const assigned = await tools.assign_task.run({ run_id: created.run_id, lane, prompt_file: prompt });
    write(assigned.output_file, "VERDICT: FIX-FIRST (1 must-fix)\n");
    await tools.record_result.run({ run_id: created.run_id, lane });
  }
  const f = await tools.ledger_add.run({ run_id: created.run_id, lane: "codex", severity: "MAJOR", description: "Fixture defect" });
  const next = await tools.next_action.run({ run_id: created.run_id });
  const action = next.now.find(({ tool }) => tool === "adjudicate");
  const before = action.runtime_evidence.find(({ verdict }) => verdict === "verified").before;
  assert.equal(before.tool, "run_claim_check");
  assert.deepEqual(before.args, { run_id: created.run_id, claim: f.id, verdict: "verified" });
  assert.equal(before.target, `review:1:${ctx.snapshot}`);
  await assert.rejects(
    async () => tools.adjudicate.run({ ...action.args, disposition: "ADOPTED", evidence: "static read" }),
    (error) => {
      assert.deepEqual(error.nextAction, before);
      return true;
    },
  );
});
