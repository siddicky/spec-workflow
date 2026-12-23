// replace_finding_check's base shape: a verified receipt on the original base that shows the defect, and a verified
// receipt of the same procedure that passes on the current merged head or on the task's own lane head. A done task's
// check needs no receipt on its adoption source (AC-14 F-030), and with a lane receipt the swap is allowed mid-wave, so a
// broken check that blocks its own fix can be replaced (AC-14 F-018). The base and lane observations are written into
// the receipt store as fixtures; the merged-head receipt is a real one taken through the fake docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, read, write, git } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-replace-base-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, { REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir, REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions") });
const { tools } = await import("../server/review-tracker.mjs");
const CLAIMS = claimsOf({ steps: 2 });
const dock = installFakeDocker(root, { exec: execRules([...CLAIMS, "P-1.1", "P-2.1"]) });
const D = drivers(tools);

// a copy of a real receipt, moved to another source / target / observation
function fixtureReceipt(runId, from, patch) {
  const id = `E-${crypto.randomBytes(16).toString("hex")}`;
  write(path.join(stateDir, "orbstack", runId, `${id}.json`), { ...from, ...patch, evidence_id: id, run_id: runId });
  return id;
}
const decision = (run, task, finding, baseline, fixed) => ({ run_id: run.run_id, task_id: task, finding_id: finding, expected_revision: read(run.state_file).revision,
  reason: "the adopted probe can never print its line", decision_ref: "fixture ruling", baseline_receipt: baseline, fixed_receipt: fixed });

test("a done task's check is swapped on a base receipt; a lane-head receipt swaps a check mid-wave; the rule still holds", async () => {
  const repo = makeRepo(root, "swap", { stateDir });
  const run = await createNewRulesBuild(tools, root, { name: "swap", repo, plan_opts: { steps: 2 } });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane: lane1 } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(run, lane1.lane_id, "T-1");
  await D.merge(run);
  const gateId = (await D.call("open_wave_gate", { run_id: run.run_id })).gate_run_id;
  const add = (d) => D.call("ledger_add", { run_id: gateId, severity: "MAJOR", description: d, scope_kind: "requirement", scope_ref: "AC-1", trigger: "GET /", consequence: "wrong", evidence: "fixture" });
  const f1 = await add("done task's finding");
  const f2 = await add("open task's finding");
  dock.setControl({ exec: [...execRules([...CLAIMS, "P-1.1", "P-2.1", f1.id, f2.id]), { when: "echo fixed", stdout: "fixed\n" }] });
  const dep = await tools.start_deployment.run({ run_id: gateId });
  const take = (claim, argv, expected) => tools.run_claim_check.run({ run_id: gateId, deployment_id: dep.deployment_id, claim, service: "web", argv, expected, observation: "fixture" });
  const adopt1 = await take(f1.id, ["echo", `${f1.id}: ok`], `${f1.id}: ok`);
  const adopt2 = await take(f2.id, ["echo", `${f2.id}: ok`], `${f2.id}: ok`);
  const merged1 = await take(f1.id, ["echo", "fixed"], "fixed");
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep.deployment_id });
  for (const [f, r] of [[f1, adopt1], [f2, adopt2]]) await D.call("adjudicate", { run_id: gateId, finding_id: f.id, disposition: "ADOPTED", evidence: r.evidence_id });
  D.gateOpen(run);

  let s = read(run.state_file);
  const base = s.base_sha;
  const t1 = s.tasks.find((t) => t.id === "T-1");
  assert.equal(t1.status, "done");
  t1.finding_ids = [f1.id];
  s.tasks.find((t) => t.id === "T-2").finding_ids = [f2.id];
  write(run.state_file, s);
  const m1 = read(path.join(stateDir, "orbstack", gateId, `${merged1.evidence_id}.json`));
  const onBase = (from, expected, claim) => fixtureReceipt(gateId, from, { claim, expected, outcome: "verified", source: { heads: { ".": base }, digest: "base" } });

  // done task (F-030 shape): no receipt on the adoption source, a base receipt instead
  const base1 = onBase(m1, "broken", f1.id);
  const done = await D.call("replace_finding_check", decision(run, "T-1", f1.id, base1, merged1.evidence_id));
  assert.equal(done.finding_id, f1.id);
  assert.ok(read(run.state_file).merge_checks.some((c) => c.ac === f1.id && /grep -Fx -- 'fixed'/.test(c.cmd)), "the done task's merge check is the new procedure");

  // refused: the baseline not on the base, and two receipts with the same observation
  const notBase = fixtureReceipt(gateId, m1, { expected: "broken", source: { heads: { ".": "f".repeat(40) }, digest: "x" } });
  await assert.rejects(async () => D.call("replace_finding_check", decision(run, "T-1", f1.id, notBase, merged1.evidence_id)), /was not taken on the original base/);
  const sameObs = onBase(m1, "fixed", f1.id);
  await assert.rejects(async () => D.call("replace_finding_check", decision(run, "T-1", f1.id, sameObs, merged1.evidence_id)), /must observe different lines/);

  // mid-wave (F-018 shape): wave 2 routes T-2, its lane returns a head; the fix is shown on that lane head
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const { lane: lane2 } = await D.iterate(run, "T-2", "mkdir -p src && echo 2 > src/f2.txt");
  s = read(run.state_file);
  const l2 = s.lanes.find((l) => l.id === lane2.lane_id);
  assert.ok(!s.waves.at(-1).merge, "wave 2 has no merge yet");
  const laneFixed = fixtureReceipt(run.run_id, m1, { claim: f2.id, expected: "fixed", outcome: "verified", target: `lane:${l2.id}:1`, source: { heads: { ".": l2.last_head_sha }, digest: "lane" } });
  const base2 = onBase(m1, "broken", f2.id);
  // a receipt on some other head is refused
  const elsewhere = fixtureReceipt(run.run_id, m1, { claim: f2.id, expected: "fixed", outcome: "verified", target: "lane:L-99:1", source: { heads: { ".": "e".repeat(40) }, digest: "y" } });
  await assert.rejects(async () => D.call("replace_finding_check", decision(run, "T-2", f2.id, base2, elsewhere)), /neither on the current merged head nor on the last head of T-2.s latest lane/);
  const mid = await D.call("replace_finding_check", decision(run, "T-2", f2.id, base2, laneFixed));
  assert.equal(mid.finding_id, f2.id);
  assert.ok(read(run.state_file).tasks.find((t) => t.id === "T-2").local_checks.some((c) => c.ac === f2.id && /grep -Fx -- 'fixed'/.test(c.cmd)));
});

const worktreePaths = (repo) => git(repo, "worktree", "list", "--porcelain")
  .split("\n")
  .filter((line) => line.startsWith("worktree "))
  .map((line) => line.slice("worktree ".length));

const baseWorktreeRoot = (repo, run) => path.join(repo, ".spec-ralph", read(run.state_file).run8, "base-worktrees");

test("start_deployment deploys accepted base commits with secret exclusion, refuses invalid bases, and cleans up detached checkouts", async () => {
  const repo = makeRepo(root, "base-deploy", {
    stateDir,
    recipeOverrides: { secret_files: [".env.secret"] },
    files: { ".gitignore": ".env.secret\n", "src/data.txt": "v0\n" },
  });
  write(path.join(repo, ".env.secret"), "TOKEN=super-secret-value\n");
  const run = await createNewRulesBuild(tools, root, { name: "base-deploy", repo, plan_opts: { steps: 2 } });

  // Wave 1 lands T-1 changing src/data.txt to v1
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane: lane1 } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt && echo v1 > src/data.txt");
  await D.attest(run, lane1.lane_id, "T-1");
  await D.merge(run);
  const gateId = (await D.call("open_wave_gate", { run_id: run.run_id })).gate_run_id;
  const f1 = await D.call("ledger_add", { run_id: gateId, severity: "MAJOR", description: "base-deploy finding", scope_kind: "requirement", scope_ref: "AC-1", trigger: "GET /", consequence: "wrong", evidence: "fixture" });
  dock.setControl({ exec: [...execRules([...CLAIMS, "P-1.1", "P-2.1", f1.id]), { when: "probe-f1", stdout: "broken\n" }] });
  const gateDep = await tools.start_deployment.run({ run_id: gateId });
  const adopt1 = await tools.run_claim_check.run({ run_id: gateId, deployment_id: gateDep.deployment_id, claim: f1.id, service: "web", argv: ["echo", `${f1.id}: ok`], expected: `${f1.id}: ok`, observation: "fixture" });
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: gateDep.deployment_id });
  await D.call("adjudicate", { run_id: gateId, finding_id: f1.id, disposition: "ADOPTED", evidence: adopt1.evidence_id });
  D.gateOpen(run);

  let s = read(run.state_file);
  const runBase = s.base_sha;
  s.tasks.find((t) => t.id === "T-2").finding_ids = [f1.id];
  write(run.state_file, s);

  // Wave 2 routes T-2 from wave2Base (wave 1's merged head, distinct from runBase)
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const { lane: lane2 } = await D.iterate(run, "T-2", "mkdir -p src && echo 2 > src/f2.txt && echo v2 > src/data.txt");
  s = read(run.state_file);
  const wave2Base = s.waves.at(-1).base_sha;
  assert.notEqual(wave2Base, runBase, "wave 2 base must differ from run base");
  const mergeWt = path.join(repo, ".spec-ralph", "worktrees", "_merge");
  const lane2Wt = s.lanes.find((l) => l.id === lane2.lane_id).worktree;
  assert.ok(fs.existsSync(mergeWt), "_merge worktree exists before base deployments");
  assert.ok(fs.existsSync(lane2Wt), "lane 2 worktree exists before base deployments");

  // Create an unrelated commit in git to prove arbitrary commits are refused
  const arbitrarySha = git(repo, "commit-tree", "HEAD^{tree}", "-m", "unrelated");

  // Refusals: every error names the way out
  await assert.rejects(
    async () => tools.start_deployment.run({ run_id: run.run_id, base_sha: arbitrarySha }),
    (err) => /not the run's base/.test(err.message) && err.message.includes(runBase) && /task_id/.test(err.message),
  );
  await assert.rejects(
    async () => tools.start_deployment.run({ run_id: run.run_id, base_sha: wave2Base }),
    (err) => /not the run's base/.test(err.message) && err.message.includes(runBase) && /task_id/.test(err.message),
  );
  await assert.rejects(
    async () => tools.start_deployment.run({ run_id: run.run_id, base_sha: wave2Base, task_id: "T-1" }),
    (err) => /not an original base of T-1/.test(err.message) && err.message.includes(runBase),
  );
  await assert.rejects(
    async () => tools.start_deployment.run({ run_id: run.run_id, lane_id: lane2.lane_id, base_sha: runBase }),
    /either lane_id .* or base_sha .* not both/,
  );
  await assert.rejects(
    async () => tools.start_deployment.run({ run_id: run.run_id, task_id: "T-2" }),
    /requires base_sha/,
  );
  await assert.rejects(
    async () => tools.start_deployment.run({ run_id: gateId, base_sha: runBase }),
    (err) => /apply only to an implementation run/.test(err.message) && err.message.includes(run.run_id),
  );

  // 1) Real base deployment on runBase (without task_id) + secret exclusion + stop_deployment cleanup
  const baseRoot = baseWorktreeRoot(repo, run);
  const runBaseDep = await tools.start_deployment.run({ run_id: run.run_id, base_sha: runBase });
  assert.equal(runBaseDep.source.heads["."], runBase);
  const runBaseSnapshot = path.join(stateDir, "orbstack", run.run_id, runBaseDep.deployment_id, "source");
  assert.equal(fs.existsSync(path.join(runBaseSnapshot, ".env.secret")), false, "secret file must be excluded from base snapshot");
  assert.ok(fs.existsSync(baseRoot), "base-worktrees directory exists while base deployment runs");
  const runBaseEntries = fs.readdirSync(baseRoot).map((name) => path.join(baseRoot, name));
  assert.equal(runBaseEntries.length, 1);
  assert.equal(fs.existsSync(path.join(runBaseEntries[0], ".env.secret")), true, "secret file is placed in detached base worktree for runtime setup");
  assert.equal(fs.readFileSync(path.join(runBaseEntries[0], "src/data.txt"), "utf8"), "v0\n");
  assert.ok(worktreePaths(repo).includes(runBaseEntries[0]), "detached base checkout is registered in git worktree list");
  assert.ok(worktreePaths(repo).includes(mergeWt), "_merge worktree remains untouched");
  assert.ok(worktreePaths(repo).includes(lane2Wt), "lane 2 worktree remains untouched");

  const runBaseReceipt = await tools.run_claim_check.run({
    run_id: run.run_id,
    deployment_id: runBaseDep.deployment_id,
    claim: f1.id,
    service: "web",
    argv: ["echo", "probe-f1"],
    expected: "broken",
    observation: "defect on run base",
  });
  assert.equal(runBaseReceipt.outcome, "verified");

  await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: runBaseDep.deployment_id });
  assert.equal(fs.existsSync(runBaseEntries[0]), false, "stop_deployment removes detached base checkout directory");
  assert.equal(worktreePaths(repo).some((p) => p.includes("base-worktrees")), false, "stop_deployment unregisters detached base checkout from git worktree list");
  assert.ok(fs.existsSync(mergeWt) && fs.existsSync(lane2Wt), "_merge and lane worktrees stay intact after stop_deployment");

  // 2) Real base deployment on wave2Base WITH task_id + real baseline accepted by replace_finding_check
  const waveBaseDep = await tools.start_deployment.run({ run_id: run.run_id, base_sha: wave2Base, task_id: "T-2" });
  assert.equal(waveBaseDep.source.heads["."], wave2Base);
  const waveBaseSnapshot = path.join(stateDir, "orbstack", run.run_id, waveBaseDep.deployment_id, "source");
  assert.equal(fs.existsSync(path.join(waveBaseSnapshot, ".env.secret")), false, "secret file must be excluded from wave base snapshot");
  const waveBaseEntries = fs.readdirSync(baseRoot).map((name) => path.join(baseRoot, name));
  assert.equal(waveBaseEntries.length, 1);
  assert.equal(fs.existsSync(path.join(waveBaseEntries[0], ".env.secret")), true, "secret file is placed in detached wave base worktree for runtime setup");
  assert.equal(fs.readFileSync(path.join(waveBaseEntries[0], "src/data.txt"), "utf8"), "v1\n");

  const waveBaseReceipt = await tools.run_claim_check.run({
    run_id: run.run_id,
    deployment_id: waveBaseDep.deployment_id,
    claim: f1.id,
    service: "web",
    argv: ["echo", "probe-f1"],
    expected: "broken",
    observation: "defect on wave 2 base",
  });
  assert.equal(waveBaseReceipt.outcome, "verified");
  await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: waveBaseDep.deployment_id });
  assert.equal(fs.existsSync(waveBaseEntries[0]), false, "wave base detached checkout removed on stop_deployment");

  // Fixed receipt on T-2's real lane head
  dock.setControl({ exec: [...execRules([...CLAIMS, "P-1.1", "P-2.1", f1.id]), { when: "probe-f1", stdout: "fixed\n" }] });
  const laneDep = await tools.start_deployment.run({ run_id: run.run_id, lane_id: lane2.lane_id });
  const fixedReceipt = await tools.run_claim_check.run({
    run_id: run.run_id,
    deployment_id: laneDep.deployment_id,
    claim: f1.id,
    service: "web",
    argv: ["echo", "probe-f1"],
    expected: "fixed",
    observation: "fixed on T-2 lane head",
  });
  assert.equal(fixedReceipt.outcome, "verified");
  await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: laneDep.deployment_id });

  const swapped = await D.call("replace_finding_check", decision(run, "T-2", f1.id, waveBaseReceipt.evidence_id, fixedReceipt.evidence_id));
  assert.equal(swapped.finding_id, f1.id);
  assert.equal(swapped.baseline_receipt, waveBaseReceipt.evidence_id);

  // 3) Rotate secret file (proves fingerprint ignores secret_files), then leave a base deployment running across close_impl_run
  write(path.join(repo, ".env.secret"), "TOKEN=rotated-secret-value\n");
  const danglingDep = await tools.start_deployment.run({ run_id: run.run_id, base_sha: runBase });
  assert.equal(danglingDep.source.heads["."], runBase);
  assert.equal(danglingDep.source.digest, runBaseDep.source.digest, "rotating secret_files must not change base source fingerprint");
  const danglingSnapshot = path.join(stateDir, "orbstack", run.run_id, danglingDep.deployment_id, "source");
  assert.equal(fs.existsSync(path.join(danglingSnapshot, ".env.secret")), false, "rotated secret file must be excluded from base snapshot");
  const danglingEntries = fs.readdirSync(baseRoot).map((name) => path.join(baseRoot, name));
  assert.equal(danglingEntries.length, 1);
  assert.equal(fs.readFileSync(path.join(danglingEntries[0], ".env.secret"), "utf8"), "TOKEN=rotated-secret-value\n");
  assert.ok(worktreePaths(repo).includes(danglingEntries[0]));

  await D.call("close_impl_run", { run_id: run.run_id, outcome: "aborted", reason: "cleanup verification" });
  assert.equal(fs.existsSync(danglingEntries[0]), false, "close_impl_run removes running base deployment's detached checkout");
  assert.equal(fs.existsSync(baseRoot), false, "close_impl_run removes empty base-worktrees directory");
  assert.equal(worktreePaths(repo).some((p) => p.includes("base-worktrees")), false, "close_impl_run leaves zero base worktrees in git worktree list");
  assert.ok(fs.existsSync(mergeWt) && fs.existsSync(lane2Wt), "_merge and lane worktrees stay intact after close_impl_run");
});

test("failed wave merge allows replacing only the finding whose check failed, then retry_wave_verification passes and open_wave_gate opens", async () => {
  const repo = makeRepo(root, "failed-merge-f024", { stateDir });
  const run = await createNewRulesBuild(tools, root, { name: "failed-merge-f024", repo, plan_opts: { steps: 3 } });
  const CLAIMS3 = claimsOf({ steps: 3 });

  // Wave 1 lands T-1 with src/obsolete.txt and src/keep.txt; gate adopts F-1 and F-2
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane: lane1 } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt && echo field > src/obsolete.txt && echo kept > src/keep.txt");
  await D.attest(run, lane1.lane_id, "T-1");
  await D.merge(run);
  const gateId = (await D.call("open_wave_gate", { run_id: run.run_id })).gate_run_id;
  const add = (d) => D.call("ledger_add", { run_id: gateId, severity: "MAJOR", description: d, scope_kind: "requirement", scope_ref: "AC-1", trigger: "GET /", consequence: "wrong", evidence: "fixture" });
  const f1 = await add("obsolete field check (Taskforge F-024 shape)");
  const f2 = await add("unrelated still-passing finding check");

  dock.setControl({ exec: execRules([...CLAIMS3, "P-1.1", "P-2.1", "P-3.1", f1.id, f2.id]) });
  const gateDep = await tools.start_deployment.run({ run_id: gateId });
  const adopt1 = await tools.run_claim_check.run({ run_id: gateId, deployment_id: gateDep.deployment_id, claim: f1.id, service: "web", argv: ["echo", `${f1.id}: ok`], expected: `${f1.id}: ok`, observation: "fixture" });
  const adopt2 = await tools.run_claim_check.run({ run_id: gateId, deployment_id: gateDep.deployment_id, claim: f2.id, service: "web", argv: ["echo", `${f2.id}: ok`], expected: `${f2.id}: ok`, observation: "fixture" });
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: gateDep.deployment_id });
  await D.call("adjudicate", { run_id: gateId, finding_id: f1.id, disposition: "ADOPTED", evidence: adopt1.evidence_id });
  await D.call("adjudicate", { run_id: gateId, finding_id: f2.id, disposition: "ADOPTED", evidence: adopt2.evidence_id });
  D.gateOpen(run);

  // Wave 2 lands T-2 (owning F-1) and T-1 owns F-2; both regression checks pass at wave 2 merge
  let s = read(run.state_file);
  const oldF1Cmd = "test -f src/obsolete.txt";
  const f2Cmd = "test -f src/keep.txt";
  s.tasks.find((t) => t.id === "T-1").finding_ids = [f2.id];
  s.tasks.find((t) => t.id === "T-1").local_checks.push({ ac: f2.id, cmd: f2Cmd });
  s.tasks.find((t) => t.id === "T-2").finding_ids = [f1.id];
  s.tasks.find((t) => t.id === "T-2").local_checks.push({ ac: f1.id, cmd: oldF1Cmd });
  s.merge_checks.push(
    { ac: f1.id, cmd: oldF1Cmd, regression_for: f1.id },
    { ac: f2.id, cmd: f2Cmd, regression_for: f2.id },
  );
  s.runtime.checks[f1.id] = { service: "web", argv: ["echo", `${f1.id}: ok`], expected: `${f1.id}: ok`, observation: "old f1 check" };
  s.runtime.checks[f2.id] = { service: "web", argv: ["echo", `${f2.id}: ok`], expected: `${f2.id}: ok`, observation: "f2 check" };
  write(run.state_file, s);

  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const { lane: lane2 } = await D.iterate(run, "T-2", "mkdir -p src && echo 2 > src/f2.txt");
  await D.attest(run, lane2.lane_id, "T-2");
  const w2Merge = await D.merge(run);
  assert.equal(w2Merge.all_checks_passed, true, "wave 2 merge passes with both old F-1 and F-2 checks");
  const wave2Base = read(run.state_file).waves.find((w) => w.n === 2).base_sha;
  assert.notEqual(wave2Base, read(run.state_file).base_sha, "wave 2 base differs from run base");
  D.gateOpen(run);

  // Wave 3 lands T-3, removing src/obsolete.txt on purpose while leaving src/keep.txt intact
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const { lane: lane3 } = await D.iterate(run, "T-3", "mkdir -p src && echo 3 > src/f3.txt && rm src/obsolete.txt");
  await D.attest(run, lane3.lane_id, "T-3");
  const w3Merge = await D.merge(run);
  assert.equal(w3Merge.all_checks_passed, false, "wave 3 merge fails on obsolete F-1 check");
  const w3State = read(run.state_file).waves.at(-1);
  assert.ok(!w3State.gate && w3State.gate_cycle == null && w3State.gate_scope == null, "wave 3 gate has not opened");
  assert.deepEqual(
    w3State.merge.merge_checks.filter((c) => c.exit !== 0).map((c) => c.ac),
    [f1.id],
    "only F-1 failed in wave 3 merge",
  );
  assert.equal(w3State.merge.merge_checks.find((c) => c.ac === f2.id)?.exit, 0, "F-2 passed in wave 3 merge");

  const runBase = read(run.state_file).base_sha;
  const f1Probe = ["sh", "-c", "test -f src/obsolete.txt && echo 'f1: broken' || echo 'f1: fixed'"];
  const f2Probe = ["echo", "probe-f2"];

  // F-2 (did NOT fail in wave 3 merge) is REFUSED when using a merged-head fixed receipt before the gate settles
  dock.setControl({ exec: [...execRules([...CLAIMS3, "P-1.1", "P-2.1", "P-3.1", f1.id, f2.id]), { when: "probe-f2", stdout: "f2: broken\n" }] });
  const f2BaseDep = await tools.start_deployment.run({ run_id: run.run_id, base_sha: runBase });
  const f2Baseline = await tools.run_claim_check.run({ run_id: run.run_id, deployment_id: f2BaseDep.deployment_id, claim: f2.id, service: "web", argv: f2Probe, expected: "f2: broken", observation: "f2 baseline" });
  await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: f2BaseDep.deployment_id });

  dock.setControl({ exec: [...execRules([...CLAIMS3, "P-1.1", "P-2.1", "P-3.1", f1.id, f2.id]), { when: "probe-f2", stdout: "f2: fixed\n" }] });
  const f2MergedDep = await tools.start_deployment.run({ run_id: run.run_id });
  const f2Fixed = await tools.run_claim_check.run({ run_id: run.run_id, deployment_id: f2MergedDep.deployment_id, claim: f2.id, service: "web", argv: f2Probe, expected: "f2: fixed", observation: "f2 fixed on merged head" });
  await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: f2MergedDep.deployment_id });

  await assert.rejects(
    async () => D.call("replace_finding_check", decision(run, "T-1", f2.id, f2Baseline.evidence_id, f2Fixed.evidence_id)),
    (err) => err.message.includes(`${f2.id}'s check did not fail in wave 3's merge`),
  );

  // F-1 (failed in wave 3 merge): take real baseline on wave2Base (with task_id T-2) and real fixed receipt on merged head
  dock.setControl({ exec: [...execRules([...CLAIMS3, "P-1.1", "P-2.1", "P-3.1", f1.id, f2.id]), { when: "src/obsolete.txt", stdout: "f1: broken\n" }] });
  const f1BaseDep = await tools.start_deployment.run({ run_id: run.run_id, base_sha: wave2Base, task_id: "T-2" });
  assert.equal(f1BaseDep.source.heads["."], wave2Base);
  const f1Baseline = await tools.run_claim_check.run({ run_id: run.run_id, deployment_id: f1BaseDep.deployment_id, claim: f1.id, service: "web", argv: f1Probe, expected: "f1: broken", observation: "obsolete file present on wave 2 base" });
  assert.equal(f1Baseline.outcome, "verified");
  await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: f1BaseDep.deployment_id });

  dock.setControl({ exec: [...execRules([...CLAIMS3, "P-1.1", "P-2.1", "P-3.1", f1.id, f2.id]), { when: "src/obsolete.txt", stdout: "f1: fixed\n" }] });
  const f1MergedDep = await tools.start_deployment.run({ run_id: run.run_id });
  assert.equal(f1MergedDep.source.heads["."], w3Merge.head_sha);
  const f1Fixed = await tools.run_claim_check.run({ run_id: run.run_id, deployment_id: f1MergedDep.deployment_id, claim: f1.id, service: "web", argv: f1Probe, expected: "f1: fixed", observation: "obsolete file removed on merged head" });
  assert.equal(f1Fixed.outcome, "verified");
  await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: f1MergedDep.deployment_id });

  const replaced = await D.call("replace_finding_check", decision(run, "T-2", f1.id, f1Baseline.evidence_id, f1Fixed.evidence_id));
  assert.equal(replaced.finding_id, f1.id);
  const afterReplace = read(run.state_file);
  assert.ok(afterReplace.merge_checks.some((c) => c.ac === f1.id && c.regression_for === f1.id && /grep -Fx -- 'f1: fixed'/.test(c.cmd)));
  assert.equal(afterReplace.runtime.checks[f1.id].expected, "f1: fixed");
  assert.equal(worktreePaths(repo).some((p) => p.includes("base-worktrees")), false, "base checkout cleaned up after stop_deployment");

  // retry_wave_verification executes the new F-1 check (host + container runtime proof) and passes
  const retry = await D.call("retry_wave_verification", { run_id: run.run_id });
  execFileSync("/bin/sh", ["-c", retry.command], { encoding: "utf8", timeout: 120000, env: process.env });
  const retryMerge = await D.call("record_wave_merge", { run_id: run.run_id });
  assert.equal(retryMerge.all_checks_passed, true, "retried wave 3 merge passes with replaced F-1 check");

  const finalWave = read(run.state_file).waves.at(-1);
  const newF1HostRow = finalWave.merge.merge_checks.find((c) => c.ac === f1.id);
  assert.ok(newF1HostRow && newF1HostRow.exit === 0 && /grep -Fx -- 'f1: fixed'/.test(newF1HostRow.cmd), "new F-1 host check ran and passed");
  assert.equal(finalWave.merge.merge_checks.some((c) => c.cmd === oldF1Cmd), false, "old F-1 host check no longer runs");
  const f1RuntimeId = finalWave.merge.runtime_evidence[f1.id];
  assert.ok(f1RuntimeId, "runtime_evidence includes replaced F-1 claim");
  const f1RuntimeReceipt = read(path.join(stateDir, "orbstack", run.run_id, `${f1RuntimeId}.json`));
  assert.equal(f1RuntimeReceipt.outcome, "verified");
  assert.equal(f1RuntimeReceipt.expected, "f1: fixed");
  assert.equal(f1RuntimeReceipt.source.heads["."], retryMerge.head_sha);

  // open_wave_gate now succeeds
  const openedGate = await D.call("open_wave_gate", { run_id: run.run_id });
  assert.equal(openedGate.gate_run_id, gateId);
  assert.ok(read(run.state_file).waves.at(-1).gate_cycle != null, "wave 3 gate opened");
});
