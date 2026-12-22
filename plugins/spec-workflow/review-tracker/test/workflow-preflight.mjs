import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "workflow-preflight-")));
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_REX = "0";
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true); // these builds have no runtime and no recipe: old rules (PD-1)
const { commandClaim } = await import("../server/orbstack.mjs");

try {
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  git("init", "-qb", "main");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--allow-empty", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  const planPath = path.join(root, "fixture.plan.md");
  fs.writeFileSync(planPath, [
    "# Fixture", "> Status: APPROVED by user", "", "## Research bases",
    "| Repo | Ref | Commit |", "|---|---|---|", `| repo | main | ${base} |`, "",
    "## Steps", "1. **Add output.**", "   - Depends on: none", "   - Files: `out.txt`", "",
    "## AC trace table", "| AC | Delivering step | Verified by |", "|---|---|---|",
    "| AC-1 | 1 | `grep -qx expected out.txt` |", "", "## Pins", "- P-1.1 Output equals expected.", "",
    "## Verification", "- `git diff --check`", "",
  ].join("\n"));

  const oldTree = path.join(root, "old worktree");
  git("worktree", "add", "-qb", "spec-ralph/fixture-deadbeef/T-1-l1", oldTree);
  const check = { service: "test", argv: ["cat", "out.txt"], expected: "expected", observation: "Reads the output", timeout_sec: 2700 };
  const args = { repo, plan_path: planPath, path_env: process.env.PATH, require_runtime_coverage: true, runtime: { checks: { "AC-1": check } } };
  const preflight = await tools.preflight_impl_run.run(args);
  assert.equal(preflight.ready, false);
  assert.match(preflight.problems.join("\n"), /old worktree.*deadbeef.*dirty: false/);
  assert.match(preflight.problems.join("\n"), /AC-1.*timeout_sec.*600/);
  assert.match(preflight.problems.join("\n"), /missing for P-1\.1/);
  assert.match(preflight.problems.join("\n"), /missing for .* \(git diff --check\)/);
  assert.equal(fs.existsSync(path.join(repo, ".spec-ralph")), false);
  git("worktree", "remove", oldTree);
  check.timeout_sec = 120;
  args.runtime.manual_checks = {
    "P-1.1": "Run the output probe against the current build deployment.",
    [commandClaim("git diff --check")]: "Verify whitespace on the build snapshot.",
  };
  const ready = await tools.preflight_impl_run.run(args);
  assert.equal(ready.ready, true, JSON.stringify(ready));
  git("worktree", "add", "-q", oldTree, "spec-ralph/fixture-deadbeef/T-1-l1");
  await assert.rejects(tools.create_impl_run.run(args), /old worktree/);
  git("worktree", "remove", oldTree);
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--allow-empty", "-qm", "changed base");
  assert.match((await tools.preflight_impl_run.run(args)).problems.join("\n"), /research base .* differs from build HEAD/);

  git("switch", "-qc", "chosen-topic");
  const trackedPlan = path.join(repo, "tracked.plan.md");
  fs.writeFileSync(trackedPlan, fs.readFileSync(planPath, "utf8").replace(base, git("rev-parse", "HEAD")));
  fs.writeFileSync(path.join(repo, "tracked.md"), "Approved spec");
  fs.writeFileSync(path.join(repo, "tracked.known-issues.md"), "# Known issues");
  git("add", "tracked.plan.md", "tracked.md", "tracked.known-issues.md");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "approve plan");
  const tracked = await tools.preflight_impl_run.run({ repo, plan_path: trackedPlan, path_env: process.env.PATH });
  assert.equal(tracked.ready, true, JSON.stringify(tracked));

  fs.writeFileSync(path.join(repo, "other.md"), "Unrelated file");
  git("add", "other.md");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "other change");
  assert.match((await tools.preflight_impl_run.run({ repo, plan_path: trackedPlan, path_env: process.env.PATH })).problems.join("\n"), /other\.md/);

  const sibling = path.join(root, "sibling");
  fs.mkdirSync(sibling);
  const siblingGit = (...args) => execFileSync("git", ["-C", sibling, ...args], { encoding: "utf8" }).trim();
  const commit = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--allow-empty", "-qm"];
  siblingGit("init", "-qb", "main");
  siblingGit(...commit, "base");
  fs.writeFileSync(path.join(root, ".spec-workspace.json"), JSON.stringify({ id: "fixture" }));
  const workspacePlan = path.join(root, "workspace.plan.md");
  fs.writeFileSync(workspacePlan, [
    "# Fixture", "> Status: APPROVED by user", "", "## Repos", "- `repo`", "- `sibling`", "",
    "## Research bases", "| Repo | Ref | Commit |", "|---|---|---|",
    `| repo | chosen-topic | ${git("rev-parse", "HEAD")} |`,
    `| sibling | main | ${siblingGit("rev-parse", "HEAD")} |`, "",
    "## Steps", "1. **Implement.**", "   - Repo: repo", "   - Files: `out.txt`",
    "2. **Prepare output.**", "   - Repo: sibling", "   - Files: `out.txt`", "",
    "## AC trace table", "| AC | Delivering step | Verified by |", "|---|---|---|",
    "| AC-1 | 1 | `grep -qx expected out.txt` |", "| AC-2 | 2 | `grep -qx expected out.txt` |", "",
  ].join("\n"));
  const workspaceArgs = { workspace: root, plan_path: workspacePlan, path_env: process.env.PATH };
  const workspaceReady = await tools.preflight_impl_run.run(workspaceArgs);
  assert.equal(workspaceReady.ready, true, JSON.stringify(workspaceReady));
  siblingGit(...commit, "new head");
  const drift = await tools.preflight_impl_run.run(workspaceArgs);
  assert.equal(drift.problems.length, 1);
  assert.match(drift.problems[0], /^sibling: research base .* differs from build HEAD/);

  const dependencyPlan = path.join(root, "dependencies.plan.md");
  fs.writeFileSync(dependencyPlan, [
    "# Fixture", "> Status: APPROVED by user", "", "## Steps",
    "1. **Implement.**", "   - Depends on: none", "   - Files: `out.txt`",
    "2. **Add test.**", "   - Depends on: none", "   - Files: `tests/out.test.mjs`", "",
    "## AC trace table", "| AC | Delivering step | Verified by |", "|---|---|---|",
    "| AC-1 | 1 | [new] `node --test tests/out.test.mjs` |", "",
  ].join("\n"));
  const dependencyArgs = { repo, plan_path: dependencyPlan, path_env: process.env.PATH };
  const dependencyPreflight = await tools.preflight_impl_run.run(dependencyArgs);
  assert.match(dependencyPreflight.warnings.join("\n"), /Only step\(s\) 2 declare it, outside delivering step 1/);

  const editor = fileURLToPath(new URL("../../skills/spec-ralplan/scripts/edit-plan.mjs", import.meta.url));
  fs.appendFileSync(planPath, "\n````sh\n## Steps\n```\n## Steps\n````\n~~~text\n## Steps\n~~~\n");
  const original = fs.readFileSync(planPath, "utf8");
  const snapshot = crypto.createHash("sha256").update(original).digest("hex");
  const edit = (edits) => spawnSync(process.execPath, [editor, planPath], { input: JSON.stringify({ snapshot, edits }), encoding: "utf8" });
  const change = { heading: "## Steps", before: "Add output.", after: "Write the expected output." };
  const bad = edit([change, { ...change, before: "already changed" }]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /expected exactly one anchor in current section/);
  assert.equal(fs.readFileSync(planPath, "utf8"), original);
  const edited = edit([change]);
  assert.equal(edited.status, 0, edited.stderr);
  assert.match(fs.readFileSync(planPath, "utf8"), /Write the expected output/);
  assert.match(edit([change]).stderr, /plan revision changed/);

  const legacy = path.join(repo, "review-run", "review-synthesis-c1.md");
  fs.mkdirSync(path.dirname(legacy));
  fs.writeFileSync(legacy, "Original");
  const lane = { lane: "codex", role: "verify", effort: "low", model: "gpt-6.2-sol" };
  const discover = { lane: "claude-blind", role: "discover", effort: "high", model: "claude-opus-5-6" };
  const first = tools.create_run.run({ name: "First", base_dir: repo, lanes: [lane, discover], require_skeleton: true });
  const prompt = path.join(root, "prompt.md");
  fs.writeFileSync(prompt, first.lanes.codex.prompt_skeleton.replaceAll(/{{(?!LEDGER)[A-Z_]+}}/g, "fixture"));
  const assign = { run_id: first.run_id, lane: "codex", prompt_file: prompt };
  assert.throws(() => tools.assign_task.run({ ...assign, command: "true" }), /tracker-generated command/);
  const task = tools.assign_task.run(assign);
  assert.match(task.command, /--model 'gpt-6\.2-sol' --effort low/);
  const altered = task.command.replace("--effort low", "--effort high");
  assert.notEqual(spawnSync("sh", ["-c", altered], { cwd: repo }).status, 0);
  assert.match(fs.readFileSync(task.err_file, "utf8"), /effort mismatch: approved low, resolved high/);
  assert.match(fs.readFileSync(tools.get_run.run({ run_id: first.run_id }).lanes.codex.task.prompt_file, "utf8"), /## Fix ledger\nempty/);
  const scope = { run_id: first.run_id };
  tools.record_result.run({ ...scope, lane: lane.lane, exit_code: 1 });
  assert.deepEqual(tools.status.run(scope).lanes.codex.launch_settings, {
    approved: { model: lane.model, effort: lane.effort },
    effective: { model: lane.model, effort: "high" },
  });
  for (const [description, stance] of [["Missing rollback", "FIXED"], ["Missing restart check", "PARTIAL"]]) {
    const finding = tools.ledger_add.run({ ...scope, lane: discover.lane, severity: "MINOR", description });
    tools.adjudicate.run({ ...scope, finding_id: finding.id, disposition: "ADOPTED", force: true, cycle_fixed: 1, note: "Edited the plan" });
    const att = { ...scope, lane: lane.lane, attestations: [{ finding_id: finding.id, stance }] };
    assert.throws(() => tools.attest.run(att), new RegExp(`${finding.id}: fix attestation evidence`));
    att.attestations[0].evidence = `Fixture evidence for ${stance}`;
    tools.attest.run(att);
  }
  tools.close_run.run({ ...scope, reason: "fixture complete", force: true });
  const second = tools.create_run.run({ name: "Second", base_dir: repo, lanes: [lane, discover], require_skeleton: true, carry_from: first.run_id });
  for (const reviewer of [lane, discover]) {
    const template = second.lanes[reviewer.lane].prompt_skeleton.replaceAll(/{{(?!LEDGER)[A-Z_]+}}/g, "fixture");
    fs.writeFileSync(prompt, template);
    tools.assign_task.run({ run_id: second.run_id, lane: reviewer.lane, prompt_file: prompt });
    const assigned = tools.get_run.run({ run_id: second.run_id }).lanes[reviewer.lane].task;
    const rendered = fs.readFileSync(assigned.prompt_file, "utf8");
    if (reviewer.role === "verify") {
      assert.match(rendered, /attested FIXED.*Fixture evidence for FIXED/);
      assert.match(rendered, /attested PARTIAL.*Fixture evidence for PARTIAL/);
    } else {
      assert.doesNotMatch(rendered, /Missing rollback|Missing restart check|Fixture evidence/);
    }
  }
  const write = (run, text) => tools.record_synthesis.run({ run_id: run.run_id, cycle: 1, text });
  const a = write(first, "First review");
  const b = write(second, "Second review");
  assert.equal(write(first, "First review").path, a.path);
  assert.equal(write(first, "First revised").revision, 2);
  assert.equal(fs.readFileSync(a.path, "utf8"), "First review");
  assert.equal(fs.readFileSync(b.path, "utf8"), "Second review");
  assert.equal(fs.readFileSync(legacy, "utf8"), "Original");
  const restored = write(first, "First review");
  assert.equal(restored.revision, 3);
  assert.equal(write(first, "First review").path, restored.path);
  assert.equal(tools.status.run({ run_id: first.run_id }).syntheses[1].at(-1), restored.path);

  const manualPlan = path.join(root, "manual.plan.md");
  fs.writeFileSync(manualPlan, fs.readFileSync(dependencyPlan, "utf8") + "\n## Verification\n- [manual:device] Inspect `device status` on the deployment.\n");
  const manualArgs = { repo, plan_path: manualPlan, path_env: process.env.PATH, runtime: {} };
  assert.match((await tools.preflight_impl_run.run(manualArgs)).problems.join("\n"), /manual_checks\[manual:device\]/);
  manualArgs.runtime.manual_checks = { "manual:device": "Check the physical device at this revision" };
  assert.equal((await tools.preflight_impl_run.run(manualArgs)).ready, true);
  const completeRuntime = { manual_checks: {
    ...manualArgs.runtime.manual_checks, "AC-1": "Inspect the output", "T-2": "Inspect the added test",
  } };
  const strictManual = await tools.preflight_impl_run.run({ ...manualArgs, require_runtime_coverage: true, runtime: completeRuntime });
  assert.equal(strictManual.ready, true, JSON.stringify(strictManual));
  const created = await tools.create_impl_run.run(manualArgs);
  assert.ok((await tools.impl_status.run({ run_id: created.run_id })).runtime_claims.includes("manual:device"));
  for (const overrides of [{ require_runtime_coverage: true }, { executor_timeout_sec: 100 }, { runtime: { manual_checks: {} } }]) {
    const resume = { ...manualArgs, ...overrides };
    const checked = await tools.preflight_impl_run.run(resume);
    assert.equal(checked.ready, false);
    await assert.rejects(tools.create_impl_run.run(resume), (err) => checked.problems.includes(err.message));
  }

} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("1 passed, 0 failed");
