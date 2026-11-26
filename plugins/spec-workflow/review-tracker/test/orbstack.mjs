import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
// Live test. Requires a running OrbStack context and a locally available nginx:latest.
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "specwf-orb-")));
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
const { tools } = await import("../server/review-tracker.mjs");
const { redact, commandClaim } = await import("../server/orbstack.mjs");
const { installRecipe, recipeFor } = await import("./helpers/realign.mjs");
const call = (name, params) => tools[name].run(params);
const stateDir = path.join(root, "state");
const deploymentDir = (run, id) => path.join(root, "state", "orbstack", run, id);
// stop keeps the deployment record and drops its source copy
const assertCleaned = (run, id) => {
  assert.ok(fs.existsSync(path.join(deploymentDir(run, id), "deployment.json")), "deployment record kept");
  assert.ok(!fs.existsSync(path.join(deploymentDir(run, id), "source")), "snapshot copy removed on stop");
};
assert.equal(redact("ok\nAuthorization: Bearer abc\nkey=s3cr3t-v4lue", { services: { web: { environment: { API_KEY: "s3cr3t-v4lue" } } } }),
  "ok\n[redacted line]\nkey=[redacted]");
assert.equal(redact("line\npassword=x"), "line\n[redacted line]");
const repo = path.join(root, "repo");
fs.mkdirSync(repo);
const git = (...argv) => execFileSync("git", ["-C", repo, ...argv], {stdio: "pipe"});
// A build runs under the new rules: its repo holds an approved environment recipe (written and approved through the recipe
// module, as the operator's command does), a preflight passes against the real OrbStack, and the build is then created.
const approveRecipe = (dir, web) => {
  fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "/.spec-ralph/\n");
  installRecipe(dir, stateDir, { recipe: recipeFor({ compose: { services: { web } }, services: ["web"] }) });
};
const newBuild = async (params) => {
  const pre = await call("preflight_impl_run", params);
  assert.equal(pre.ready, true, JSON.stringify(pre));
  return call("create_impl_run", params);
};
let run_id, buildId, laneBuildId, passBuildId, workspaceId;
try {
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.test");
  git("config", "commit.gpgsign", "false");
  fs.writeFileSync(path.join(repo, "index.html"), "baseline-response\n");
  const recipe = { services: { web: { image: "nginx:latest", environment: { MARK: "a$$b" }, volumes: ["./index.html:/usr/share/nginx/html/index.html:ro"], healthcheck: { test: ["CMD", "curl", "-fsS", "http://localhost/"], interval: "1s", timeout: "2s", retries: 10 } } } };
  fs.writeFileSync(path.join(repo, "compose.yaml"), JSON.stringify(recipe));
  git("add", ".");
  git("commit", "-qm", "fixture");
  ({ run_id } = await call("create_run", { name: "orb smoke", base_dir: repo, lanes: ["codex", "claude-blind"], runtime: {}, confirmation_scope: "full", review_contract_version: 0 }));
  const finding = await call("ledger_add", { run_id, severity: "MAJOR", description: "nginx serves baseline-response" });
  const failedRecipe = { services: { web: { ...recipe.services.web, entrypoint: ["false"] } } };
  // Docker's own output follows the message, so a failed start can be diagnosed
  await assert.rejects(call("start_deployment", { run_id, recipe: failedRecipe }), /Compose up failed or readiness timed out: \S/);
  const failedStart = (await call("get_deployment_status", { run_id })).deployments[0];
  assert.equal(failedStart.status, "stopped");
  assertCleaned(run_id, failedStart.deployment_id);
  const deployment = await call("start_deployment", { run_id });
  const args = { run_id, deployment_id: deployment.deployment_id, claim: finding.id, service: "web", argv: ["curl", "-fsS", "http://localhost/"], observation: "GET / serves fixture body" };
  assert.throws(() => call("adjudicate", { run_id, finding_id: finding.id, disposition: "ADOPTED", evidence: "E-" + "0".repeat(32) }), /needs verified OrbStack/);
  const blocked = await call("run_claim_check", { ...args, expected: "not-observed" });
  assert.equal(blocked.outcome, "blocked");
  const skipped = await call("run_claim_check", { ...args, argv: ["sh", "-c", "printf '%s\\n' 'no tests ran' 'claimed marker'"],
    expected: "claimed marker" });
  assert.equal(skipped.outcome, "blocked");
  assert.throws(() => call("adjudicate", { run_id, finding_id: finding.id, disposition: "ADOPTED", evidence: blocked.evidence_id }), /needs verified OrbStack/);
  const verified = await call("run_claim_check", { ...args, expected: "baseline-response" });
  assert.equal(verified.outcome, "verified");
  assert.equal((await call("adjudicate", { run_id, finding_id: finding.id, disposition: "ADOPTED", evidence: verified.evidence_id })).runtime_disposition, verified.evidence_id);
  const status = await call("get_deployment_status", { run_id, deployment_id: deployment.deployment_id });
  assert.equal(status.services[0].health, "healthy");
  // A literal `$$` in the recipe reaches the container as one `$`: compose config output is not escaped a second time.
  const dollar = await call("run_claim_check", { ...args, claim: "dollar-mark", argv: ["printenv", "MARK"], expected: "a$b", observation: "MARK keeps one literal dollar" });
  assert.equal(dollar.outcome, "verified");
  assert.equal(dollar.level, undefined, "a receipt without a level states none");
  // 1.20.0: the check level is stored on the receipt; an unknown level is refused before anything runs.
  const leveled = await call("run_claim_check", { ...args, claim: "level-mark", argv: ["printenv", "MARK"], expected: "a$b", observation: "MARK keeps one literal dollar", level: "sql" });
  assert.equal(leveled.level, "sql");
  assert.equal((await call("get_deployment_status", { run_id })).claims.find((item) => item.evidence_id === leveled.evidence_id).level, "sql");
  await assert.rejects(call("run_claim_check", { ...args, claim: "level-bad", argv: ["printenv", "MARK"], expected: "a$b", observation: "MARK keeps one literal dollar", level: "browser" }), /level must be one of/);
  await assert.rejects(call("start_deployment", { run_id, recipe: { services: { web: { ...recipe.services.web, sysctls: { "net.core.somaxconn": "1024" } } } } }), /project-scoped/);
  const probeTag = "specwf-tagprobe:latest";
  const removeProbe = () => { try { execFileSync("docker", ["image", "rm", "-f", probeTag], { stdio: "pipe" }); } catch {} };
  removeProbe();
  const tagged = await call("start_deployment", { run_id, recipe: { services: { web: { build: { context: ".", dockerfile_inline: "FROM nginx:latest", tags: [probeTag] } } } } });
  await call("stop_deployment", { run_id, deployment_id: tagged.deployment_id });
  assert.throws(() => execFileSync("docker", ["image", "inspect", probeTag], { stdio: "pipe" }), "build.tags must not create a shared local tag");
  removeProbe();
  // 1.23.0: a one-sided check (`cond && echo <line>`) is recorded with a warning; it could never show a fixed state.
  const oneSidedCheck = await call("run_claim_check", { ...args, argv: ["sh", "-c", "curl -fsS http://localhost/ | grep -q baseline && echo 'body still baseline'"],
    expected: "body still baseline", observation: "GET / still serves the baseline body" });
  assert.equal(oneSidedCheck.outcome, "verified");
  assert.match(oneSidedCheck.warnings?.[0] ?? "", /one-sided check/);
  const passOnly = await call("run_claim_check", { ...args, claim: "AC-1", argv: oneSidedCheck.argv, expected: "body still baseline",
    observation: "pass-only acceptance check" });
  assert.equal(passOnly.warnings, undefined, "pass-only stays the rule for acceptance checks");
  const twoSided = await call("run_claim_check", { ...args, argv: ["sh", "-c", "b=$(curl -fsS http://localhost/); echo \"body: $b\""],
    expected: "body: baseline-response", observation: "GET / body, printed either way" });
  assert.equal(twoSided.outcome, "verified");
  assert.equal(twoSided.warnings, undefined, "a two-sided check carries no warning");
  // A re-adoption citing another receipt no longer drifts silently: the replay receipt stays, or rebaseline replaces it.
  const readopt = { run_id, finding_id: finding.id, disposition: "ADOPTED", force: true, note: "re-adopt" };
  assert.throws(() => call("adjudicate", { ...readopt, evidence: twoSided.evidence_id }), new RegExp(`replay receipt stays ${verified.evidence_id}`));
  assert.throws(() => call("adjudicate", { ...readopt, disposition: "STALE", rebaseline: true, evidence: twoSided.evidence_id }), /rebaseline replaces/);
  assert.throws(() => call("adjudicate", { ...readopt, rebaseline: true, evidence: "checked by hand" }), /rebaseline needs evidence/);
  assert.throws(() => call("adjudicate", { ...readopt, note: undefined, rebaseline: true, evidence: twoSided.evidence_id }), /rebaseline replaces/, "rebaseline checks the note itself");
  assert.equal((await call("adjudicate", { ...readopt, evidence: verified.evidence_id })).runtime_disposition, verified.evidence_id, "citing the kept receipt still works");
  const rebased = await call("adjudicate", { ...readopt, rebaseline: true, evidence: twoSided.evidence_id });
  assert.equal(rebased.runtime_disposition, twoSided.evidence_id);
  assert.equal(rebased.adoption_evidence, twoSided.evidence_id, "adoption_evidence names the receipt FIXED must replay");
  fs.writeFileSync(path.join(repo, "index.html"), "changed\n");
  assert.throws(() => call("attest", { run_id, lane: "codex", attestations: [{ finding_id: finding.id, stance: "CONFIRM", evidence: verified.evidence_id }] }), /baseline changed/);
  await call("stop_deployment", { run_id, deployment_id: deployment.deployment_id });
  assertCleaned(run_id, deployment.deployment_id);
  assert.equal((await call("stop_deployment", { run_id, deployment_id: deployment.deployment_id })).status, "stopped", "stop is safe to retry");
  await call("close_run", { run_id, reason: "fixture complete" });

  const planPath = path.join(root, "fixture.plan.md");
  const plan = [
    "# Fixture", "> Status: APPROVED by user", "", "## Steps", "",
    "1. **Serve candidate body.** Files: \`index.html\`.", "   Depends on: none", "",
    "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
    "| AC-1 | 1 | [static_assertion] \`grep -qx changed index.html\` |", "",
    "## Pins", "", "- P-1.1 GET / serves the body changed", "",
  ].join("\n");
  fs.writeFileSync(planPath, plan);
  git("add", "index.html");
  git("commit", "-qm", "serve candidate body");
  const hash = crypto.createHash("sha256").update(plan).digest("hex");
  ({ run_id } = await call("create_run", {
    name: "future behavior", base_dir: repo, lanes: ["codex"], runtime: { recipe },
    artifact_path: planPath, snapshot: hash, confirmation_scope: "full", convergence_check: false, review_contract_version: 0,
  }));
  const obligation = await call("ledger_add", { run_id, severity: "MAJOR", description: "Plan must verify the response body in the build" });
  assert.throws(() => call("adjudicate", { run_id, finding_id: obligation.id, disposition: "ADOPTED", runtime_obligation: "P-9.1" }), /must name a pin/);
  await call("adjudicate", { run_id, finding_id: obligation.id, disposition: "ADOPTED", runtime_obligation: "P-1.1", cycle_fixed: 1 });
  assert.throws(() => call("adjudicate", { run_id, finding_id: obligation.id, disposition: "ADOPTED", force: true, note: "rebaseline a pin", rebaseline: true, evidence: `E-${"0".repeat(32)}` }),
    /bound to pin P-1\.1/, "a pinned finding has no replay receipt to rebaseline");
  await call("attest", { run_id, lane: "codex", attestations: [{ finding_id: obligation.id, stance: "FIXED", evidence: "P-1.1 names the response" }] });
  const gate = await call("gate_status", { run_id });
  assert.equal(gate.runtime_claims[0].build_obligation, "P-1.1");
  assert.ok(gate.reasons.every((reason) => !reason.includes("OrbStack evidence pending")));
  await call("close_run", { run_id, reason: "plan obligation fixture complete" });

  // A stored receipt survives next_cycle on a diff-scoped plan review: the cycle and plan sha change, the source does not.
  const reviewPlan = path.join(root, "review.plan.md");
  const planSha = (text) => crypto.createHash("sha256").update(text).digest("hex");
  fs.writeFileSync(reviewPlan, plan);
  ({ run_id } = await call("create_run", {
    name: "receipt across cycles", base_dir: repo, lanes: ["codex"], runtime: { recipe },
    artifact_path: reviewPlan, snapshot: planSha(plan), confirmation_scope: "diff", review_contract_version: 0,
  }));
  const refuted = await call("ledger_add", { run_id, severity: "MAJOR", description: "nginx does not serve the candidate body" });
  const cycleDeployment = await call("start_deployment", { run_id });
  const contradiction = await call("run_claim_check", { run_id, deployment_id: cycleDeployment.deployment_id, claim: refuted.id, service: "web",
    argv: ["curl", "-fsS", "http://localhost/"], expected: "changed", observation: "GET / serves the candidate body", verdict: "contradicted" });
  assert.equal(contradiction.outcome, "contradicted");
  await call("adjudicate", { run_id, finding_id: refuted.id, disposition: "ADJUDICATED-INVALID", evidence: contradiction.evidence_id });
  await call("stop_deployment", { run_id, deployment_id: cycleDeployment.deployment_id });
  const claimStatus = async () => {
    const g = await call("gate_status", { run_id });
    assert.ok(g.reasons.every((reason) => !reason.includes("OrbStack evidence pending")), JSON.stringify(g.reasons));
    return g.runtime_claims.find((item) => item.claim === refuted.id)?.status;
  };
  assert.equal(await claimStatus(), "contradicted");
  const revised = plan + "\n<!-- revised -->\n";
  fs.writeFileSync(reviewPlan, revised);
  await call("next_cycle", { run_id, snapshot: planSha(revised), artifact_path: reviewPlan });
  assert.equal(await claimStatus(), "contradicted");
  await call("close_run", { run_id, reason: "receipt across cycles fixture complete" });

  const checkDefinition = { service: "web", argv: args.argv, expected: "changed", observation: "GET / serves the candidate body" };
  approveRecipe(repo, recipe.services.web);
  const build = await newBuild({ plan_path: planPath, repo, path_env: process.env.PATH,
    qa_mcp_servers: { playwright: null }, runtime: { checks: { "AC-1": checkDefinition, "P-1.1": { ...checkDefinition, expected: "not the candidate body" } } } });
  buildId = build.run_id;
  const scope = { run_id: buildId };
  await call("resolve_task", { ...scope, task_id: "T-1", resolution: "on_base", reason: "candidate already on base" });
  await call("route_wave", { ...scope, candidates: [] });
  const merge = await call("assign_wave_merge", scope);
  execFileSync("/bin/sh", ["-c", merge.command], { timeout: 60_000 });
  // the merge starts its own deployment from the approved recipe and runs every declared check; P-1.1's declared check does
  // not observe the candidate, so the merge cannot be recorded until a receipt for P-1.1 is verified
  await assert.rejects(call("record_wave_merge", scope), /OrbStack evidence required for P-1.1/);
  const auto = await call("get_deployment_status", scope);
  assert.equal(auto.claims.find((item) => item.claim === "AC-1")?.outcome, "verified");
  assert.notEqual(auto.claims.find((item) => item.claim === "P-1.1")?.outcome, "verified");
  const candidate = await call("start_deployment", scope);
  const observed = { ...scope, deployment_id: candidate.deployment_id, ...checkDefinition };
  const pin = await call("run_claim_check", { ...observed, claim: "P-1.1" });
  assert.equal(pin.outcome, "verified");
  await call("stop_deployment", { ...scope, deployment_id: candidate.deployment_id });
  const c = await call("record_wave_merge", scope);
  assert.equal(c.all_checks_passed, true);
  assert.deepEqual(Object.keys(c.runtime_evidence).sort(), ["AC-1", "P-1.1"]);
  const stopped = await call("get_deployment_status", scope);
  assert.ok(stopped.deployments.every((item) => item.status === "stopped"));
  for (const item of stopped.deployments) assertCleaned(buildId, item.deployment_id);
  await call("open_wave_gate", scope);
  const page = path.join(merge.merge_worktree, "index.html");
  fs.writeFileSync(page, "stale\n");
  await assert.rejects(async () => call("record_wave_gate", scope), /OrbStack evidence required/);
  fs.writeFileSync(page, "changed\n");
  assert.equal((await call("record_wave_gate", scope)).gate, "OPEN");
  await call("close_impl_run", { ...scope, outcome: "complete" });
  assert.ok((await call("get_deployment_status", scope)).deployments.every((item) => item.status === "stopped"));
  const laneRepo = path.join(root, "lane-repo");
  execFileSync("git", ["clone", "--local", "--quiet", repo, laneRepo]);
  const laneGit = (cwd, ...argv) => execFileSync("git", ["-C", cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false", ...argv], { stdio: "pipe" });
  fs.writeFileSync(path.join(laneRepo, "index.html"), "baseline-response\n");
  laneGit(laneRepo, "commit", "-qam", "reset response before lane");
  approveRecipe(laneRepo, recipe.services.web);
  const laneBuild = await newBuild({ plan_path: planPath, repo: laneRepo, path_env: process.env.PATH,
    qa_mcp_servers: { playwright: null }, runtime: { checks: { "AC-1": checkDefinition, "P-1.1": checkDefinition } } });
  laneBuildId = laneBuild.run_id;
  const laneScope = { run_id: laneBuildId };
  await call("route_wave", { ...laneScope, candidates: [{ task_id: "T-1" }] });
  const assignment = await call("assign_lane_iteration", { ...laneScope, task_id: "T-1" });
  laneGit(laneRepo, "worktree", "add", "-b", assignment.branch, assignment.worktree, assignment.start_from);
  fs.writeFileSync(path.join(assignment.worktree, "index.html"), "changed\n");
  laneGit(assignment.worktree, "commit", "-qam", "serve candidate");
  const head = laneGit(assignment.worktree, "rev-parse", "HEAD").toString().trim();
  execFileSync("grep", ["-qx", "changed", "index.html"], { cwd: assignment.worktree });
  fs.writeFileSync(path.join(assignment.out_dir, "result.json"), JSON.stringify({
    iter: assignment.iteration, head_sha: head, committed: true, changed_files: ["index.html"],
    checks: [{ ac: "AC-1", cmd: "grep -qx changed index.html", exit: 0 }], all_passed: true,
  }));
  const laneArgs = { ...laneScope, lane_id: assignment.lane_id };
  const iteration = await call("record_lane_iteration", { ...laneArgs, jev: false, jev_skip_reason: "local fixture" });
  assert.deepEqual(Object.keys(iteration.runtime_evidence), ["AC-1", "P-1.1"]);
  const attester = await call("assign_lane_attest", laneArgs);
  fs.writeFileSync(attester.output_file, `ATTEST T-1: FIXED — replayed ${iteration.runtime_evidence["P-1.1"]}\n`);
  assert.equal((await call("record_lane_attest", laneArgs)).stance, "FIXED");
  // 1.23.0: on a gate run, a FIXED attestation may cite the build's verified finding-check receipt for the finding on
  // the gated head instead of replaying a (one-sided) adoption command. This is the one fixture whose wave lands a
  // commit, so open_wave_gate creates a real gate run here.
  const laneMerge = await call("assign_wave_merge", laneScope);
  execFileSync("/bin/sh", ["-c", laneMerge.command], { timeout: 60_000 });
  const laneMerged = await call("record_wave_merge", laneScope);
  assert.equal(laneMerged.all_checks_passed, true);
  const opened = await call("open_wave_gate", laneScope);
  assert.ok(opened.gate_run_id && opened.gate_run_id !== laneBuildId, JSON.stringify(opened));
  assert.equal(opened.no_review, undefined);
  {
    const gateId = opened.gate_run_id;
    const gateFinding = await call("ledger_add", { run_id: gateId, severity: "MAJOR", description: "fixture finding fixed on the merged head",
      scope_kind: "requirement", scope_ref: "AC-1", trigger: "GET / on the merged head", consequence: "the page is not the candidate body", evidence: "fixture" });
    const gateDeployment = await call("start_deployment", { run_id: gateId });
    const defect = await call("run_claim_check", { run_id: gateId, deployment_id: gateDeployment.deployment_id, claim: gateFinding.id, service: "web",
      argv: ["sh", "-c", "curl -fsS http://localhost/ | grep -q changed && echo 'one-sided defect line'"], expected: "one-sided defect line",
      observation: "one-sided adoption command" });
    assert.ok(defect.warnings?.length, "the adoption command is flagged one-sided");
    await call("adjudicate", { run_id: gateId, finding_id: gateFinding.id, disposition: "ADOPTED", evidence: defect.evidence_id });
    const other = await call("run_claim_check", { run_id: gateId, deployment_id: gateDeployment.deployment_id, claim: gateFinding.id, service: "web",
      argv: ["curl", "-fsS", "http://localhost/"], expected: "changed", observation: "another command", verdict: "contradicted" });
    await call("stop_deployment", { run_id: gateId, deployment_id: gateDeployment.deployment_id });
    const lane = Object.keys((await call("get_run", { run_id: gateId })).lanes)[0];
    const fixed = (evidence) => call("attest", { run_id: gateId, lane, attestations: [{ finding_id: gateFinding.id, stance: "FIXED", evidence }] });
    assert.throws(() => fixed(other.evidence_id), /cite the build's verified finding-check receipt/, "a gate-run receipt that is not a replay");

    // The build reaches the finding's receipt the way a real build does. The gate records the finding with its check, which
    // becomes a task of the next wave; that wave's merge records the receipt. Nothing here writes to the build's state.
    const findingCmd = "grep -qx changed index.html";
    const gated = await call("record_wave_gate", { ...laneScope, finding_checks: { [gateFinding.id]: findingCmd } });
    assert.equal(gated.new_tasks.length, 1, JSON.stringify(gated));
    const fixTask = gated.new_tasks[0];
    await call("route_wave", { ...laneScope, candidates: [{ task_id: fixTask }] });
    const second = await call("assign_lane_iteration", { ...laneScope, task_id: fixTask });
    laneGit(laneRepo, "worktree", "add", "-b", second.branch, second.worktree, second.start_from);
    fs.writeFileSync(path.join(second.worktree, "FIXED.md"), `${gateFinding.id} fixed\n`);
    laneGit(second.worktree, "add", "FIXED.md");
    laneGit(second.worktree, "commit", "-qm", `fix ${gateFinding.id}`);
    const secondHead = laneGit(second.worktree, "rev-parse", "HEAD").toString().trim();
    execFileSync("/bin/sh", ["-c", findingCmd], { cwd: second.worktree });
    fs.writeFileSync(path.join(second.out_dir, "result.json"), JSON.stringify({
      iter: second.iteration, head_sha: secondHead, committed: true, changed_files: ["FIXED.md"],
      checks: [{ ac: gateFinding.id, cmd: findingCmd, exit: 0 }], all_passed: true,
    }));
    const secondArgs = { ...laneScope, lane_id: second.lane_id };
    // the finding's own check is not in runtime.checks: its receipt comes from running it on the lane head, then on the merge
    const findingRun = (scope, deployment) => call("run_claim_check", { ...scope, deployment_id: deployment.deployment_id, claim: gateFinding.id, service: "web",
      argv: ["sh", "-c", "grep -qx changed /usr/share/nginx/html/index.html && echo fixed"], expected: "fixed", observation: "finding check passes" });
    await assert.rejects(call("record_lane_iteration", { ...secondArgs, jev: false, jev_skip_reason: "local fixture" }), new RegExp(`OrbStack evidence required for ${gateFinding.id}`));
    const laneDeployment = await call("start_deployment", { ...laneScope, lane_id: second.lane_id });
    const laneReceipt = await findingRun(laneScope, laneDeployment);
    assert.equal(laneReceipt.outcome, "verified");
    await call("stop_deployment", { ...laneScope, deployment_id: laneDeployment.deployment_id });
    assert.throws(() => fixed(laneReceipt.evidence_id), /no wave merge recorded/, "a build receipt the merge never recorded for the finding");
    const secondIteration = await call("record_lane_iteration", { ...secondArgs, jev: false, jev_skip_reason: "local fixture" });
    assert.ok(secondIteration.runtime_evidence[gateFinding.id], "the lane head carries a receipt for the finding");
    const secondAttest = await call("assign_lane_attest", secondArgs);
    fs.writeFileSync(secondAttest.output_file, `ATTEST ${fixTask}: FIXED — replayed ${secondIteration.runtime_evidence[gateFinding.id]}\n`);
    assert.equal((await call("record_lane_attest", secondArgs)).stance, "FIXED");

    // the second wave's merge records the receipt for the finding on its own head
    const secondMerge = await call("assign_wave_merge", laneScope);
    execFileSync("/bin/sh", ["-c", secondMerge.command], { timeout: 60_000 });
    await assert.rejects(call("record_wave_merge", laneScope), new RegExp(`OrbStack evidence required for ${gateFinding.id}`));
    const mergeDeployment = await call("start_deployment", laneScope);
    const findingCheck = await findingRun(laneScope, mergeDeployment);
    assert.equal(findingCheck.outcome, "verified");
    await call("stop_deployment", { ...laneScope, deployment_id: mergeDeployment.deployment_id });
    const secondMerged = await call("record_wave_merge", laneScope);
    assert.equal(secondMerged.all_checks_passed, true);
    assert.equal(secondMerged.runtime_evidence[gateFinding.id], findingCheck.evidence_id, "the merge result carries the finding's receipt");
    const mergeHead = laneGit(secondMerge.merge_worktree, "rev-parse", "HEAD").toString().trim();
    const receipt = (await call("get_deployment_status", laneScope)).claims.find((item) => item.evidence_id === findingCheck.evidence_id);
    assert.equal(receipt.outcome, "verified");
    assert.equal(receipt.target.split(":")[0], "merge");
    assert.equal(receipt.source.heads["."], mergeHead, "the receipt is for the head of the second wave's merge");
    console.log(`finding receipt ${findingCheck.evidence_id} for ${gateFinding.id} on merge head ${mergeHead}`);

    // the next gate cycle reviews that head; a FIXED attestation may cite the receipt
    const reopened = await call("open_wave_gate", laneScope);
    assert.equal(reopened.gate_run_id, gateId);
    assert.ok(reopened.carried_findings.some((c) => c.finding_id === gateFinding.id), "the fix task's finding awaits attestation");
    await call("adjudicate", { run_id: gateId, finding_id: gateFinding.id, disposition: "ADOPTED", cycle_fixed: reopened.cycle, force: true, note: `${fixTask} landed it` });
    // a receipt the merge recorded for another claim is not the finding's check (the merge records it under AC-1, not the finding)
    assert.ok(secondMerged.runtime_evidence["AC-1"], "the merge carries a receipt for AC-1");
    assert.throws(() => fixed(secondMerged.runtime_evidence["AC-1"]), /no wave merge recorded/, "a receipt for another claim");
    const lanePage = path.join(secondMerge.merge_worktree, "index.html");
    fs.writeFileSync(lanePage, "drifted\n");
    assert.throws(() => fixed(findingCheck.evidence_id), /another source than the gated head/, "a receipt on a stale source");
    fs.writeFileSync(lanePage, "changed\n");
    await fixed(findingCheck.evidence_id);
    const claim = (await call("gate_status", { run_id: gateId })).runtime_claims.find((c) => c.claim === gateFinding.id);
    assert.equal(claim.status, "verified");
    assert.equal(claim.evidence_id, findingCheck.evidence_id);
  }
  await call("close_impl_run", { ...laneScope, outcome: "aborted", reason: "lane fixture complete" });

  // pass*: a wave whose only failure is a Verification command already failing on the base still runs the automatic checks
  const passRepo = path.join(root, "pass-repo");
  execFileSync("git", ["clone", "--local", "--quiet", repo, passRepo]);
  const known = "sh -c 'echo FAIL known issue; exit 1'";
  const passPlan = path.join(root, "pass.plan.md");
  fs.writeFileSync(passPlan, plan + `\n## Verification\n\n- \`${known}\`\n`);
  approveRecipe(passRepo, recipe.services.web);
  const passBuild = await newBuild({ plan_path: passPlan, repo: passRepo, path_env: process.env.PATH,
    qa_mcp_servers: { playwright: null },
    runtime: { checks: { "AC-1": checkDefinition, "P-1.1": checkDefinition, [commandClaim(known)]: checkDefinition } } });
  passBuildId = passBuild.run_id;
  const passScope = { run_id: passBuildId };
  await call("resolve_task", { ...passScope, task_id: "T-1", resolution: "on_base", reason: "candidate already on base" });
  await call("route_wave", { ...passScope, candidates: [] });
  const passMerge = await call("assign_wave_merge", passScope);
  execFileSync("/bin/sh", ["-c", passMerge.command], { timeout: 60_000 });
  const passRecorded = await call("record_wave_merge", passScope);
  assert.equal(passRecorded.all_checks_passed, true);
  assert.equal(passRecorded.preexisting.length, 1, "the wave is pass*, not a plain pass");
  assert.deepEqual(Object.keys(passRecorded.runtime_evidence).sort(), ["AC-1", "P-1.1", commandClaim(known)].sort());
  await call("close_impl_run", { ...passScope, outcome: "aborted", reason: "pass* fixture complete" });
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, ".spec-workspace.json"), "{}");
  for (const [name, body] of [["alpha", "alpha snapshot"], ["beta", "beta snapshot"]]) {
    const dir = path.join(workspace, name);
    fs.mkdirSync(dir);
    const runGit = (...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
    runGit("init", "-q");
    fs.writeFileSync(path.join(dir, `${name}.html`), body + "\n");
    runGit("add", ".");
    runGit("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", name);
  }
  const workspaceRecipe = { services: { web: { image: "nginx:latest",
    volumes: ["./alpha/alpha.html:/usr/share/nginx/html/alpha.html:ro", "./beta/beta.html:/usr/share/nginx/html/beta.html:ro"] } } };
  const workspaceRun = await call("create_run", { name: "workspace", workspace, base_dir: path.join(workspace, ".spec-ralph", "reviews", "workspace"),
    lanes: ["codex"], runtime: { recipe: workspaceRecipe } });
  workspaceId = workspaceRun.run_id;
  const shared = { run_id: workspaceId };
  const [first, second] = await Promise.all([call("start_deployment", shared), call("start_deployment", shared)]);
  await call("stop_deployment", { ...shared, deployment_id: first.deployment_id });
  const crossRepo = await call("run_claim_check", { ...shared, deployment_id: second.deployment_id, service: "web", claim: "cross-repo",
    argv: ["sh", "-ec", 'a=$(curl -fsS http://localhost/alpha.html); b=$(curl -fsS http://localhost/beta.html); printf "%s + %s\n" "$a" "$b"'],
    observation: "GET exposes both workspace repos", expected: "alpha snapshot + beta snapshot" });
  assert.equal(crossRepo.outcome, "verified");
  assert.deepEqual(Object.keys(crossRepo.source.heads).sort(), ["alpha", "beta"]);
  console.log("Passed real OrbStack review, one-sided/rebaseline, gate finding-check FIXED, future obligation, lane, merged build and workspace smoke");

} finally {
  for (const id of [run_id, buildId, laneBuildId, passBuildId, workspaceId].filter(Boolean)) {
    for (const deployment of (await call("get_deployment_status", { run_id: id })).deployments) {
      await call("stop_deployment", { run_id: id, deployment_id: deployment.deployment_id });
    }
  }
  fs.rmSync(root, { recursive: true, force: true });
}
