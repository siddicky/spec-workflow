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
const call = (name, params) => tools[name].run(params);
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
  const build = await call("create_impl_run", { plan_path: planPath, repo, path_env: process.env.PATH,
    setup_cmds: [], qa_mcp_servers: { playwright: null }, runtime: { recipe, checks: { "AC-1": checkDefinition } }, review_contract_version: 0 });
  buildId = build.run_id;
  const scope = { run_id: buildId };
  await call("resolve_task", { ...scope, task_id: "T-1", resolution: "on_base", reason: "candidate already on base" });
  await call("route_wave", { ...scope, candidates: [] });
  const merge = await call("assign_wave_merge", scope);
  execFileSync("/bin/sh", ["-c", merge.command], { timeout: 60_000 });
  await assert.rejects(call("record_wave_merge", scope), /OrbStack evidence required for P-1.1/);
  const auto = await call("get_deployment_status", scope);
  assert.equal(auto.claims.find((item) => item.claim === "AC-1")?.outcome, "verified");
  assert.ok(auto.deployments.every((item) => item.status === "stopped"));
  for (const item of auto.deployments) assertCleaned(buildId, item.deployment_id);
  const candidate = await call("start_deployment", scope);
  const observed = { ...scope, deployment_id: candidate.deployment_id, ...checkDefinition };
  const pin = await call("run_claim_check", { ...observed, claim: "P-1.1" });
  assert.equal(pin.outcome, "verified");
  const c = await call("record_wave_merge", scope);
  assert.equal(c.all_checks_passed, true);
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
  const laneBuild = await call("create_impl_run", { plan_path: planPath, repo: laneRepo, path_env: process.env.PATH, setup_cmds: [],
    qa_mcp_servers: { playwright: null }, runtime: { recipe, checks: { "AC-1": checkDefinition, "P-1.1": checkDefinition } }, review_contract_version: 0 });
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
  await call("close_impl_run", { ...laneScope, outcome: "aborted", reason: "lane fixture complete" });

  // pass*: a wave whose only failure is a Verification command already failing on the base still runs the automatic checks
  const passRepo = path.join(root, "pass-repo");
  execFileSync("git", ["clone", "--local", "--quiet", repo, passRepo]);
  const known = "sh -c 'echo FAIL known issue; exit 1'";
  const passPlan = path.join(root, "pass.plan.md");
  fs.writeFileSync(passPlan, plan + `\n## Verification\n\n- \`${known}\`\n`);
  const passBuild = await call("create_impl_run", { plan_path: passPlan, repo: passRepo, path_env: process.env.PATH, setup_cmds: [],
    qa_mcp_servers: { playwright: null }, review_contract_version: 0,
    runtime: { recipe, checks: { "AC-1": checkDefinition, "P-1.1": checkDefinition, [commandClaim(known)]: checkDefinition } } });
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
  console.log("Passed real OrbStack review, future obligation, lane, merged build and workspace smoke");

} finally {
  for (const id of [run_id, buildId, laneBuildId, passBuildId, workspaceId].filter(Boolean)) {
    for (const deployment of (await call("get_deployment_status", { run_id: id })).deployments) {
      await call("stop_deployment", { run_id: id, deployment_id: deployment.deployment_id });
    }
  }
  fs.rmSync(root, { recursive: true, force: true });
}
