import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, runtimeFor, drivers, read, write } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "../server/review-tracker.mjs");
const PINS = path.join(HERE, "monotonic-pins.mjs");
const root = tmpRoot("rt-mono-e2e-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
Object.assign(process.env, {
  HOME: path.join(root, "home"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "../companions"),
});
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools } = await import(SERVER);
const d = drivers(tools);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const skill = (name) => fs.readFileSync(path.join(HERE, "../../skills", name, "SKILL.md"), "utf8");
const sentences = (text) => text.replace(/\s+/g, " ").split(/(?<=\.) /);

function assertSkillOptsIn(name, call) {
  const text = skill(name);
  if (call === "create_impl_run") {
    const calls = Array.from(text.matchAll(/create_impl_run \{[^}]*\}/g), ([c]) => c);
    assert.ok(calls.length >= 2, name + " shows the single-repo and workspace create_impl_run argument lists");
    for (const c of calls) assert.match(c, /monotonic_gate: true/, name + ": " + c.slice(0, 80));
  } else {
    const args = text.split("\n").filter((l) => l.startsWith("- `name` `<slug>-plan`") || l.startsWith("- `create_run` with"));
    assert.equal(args.length, 2, name + " lists the create_run arguments of a normal and a light run");
    for (const l of args) assert.match(l, /`monotonic_gate: true`/, name + ": " + l.slice(0, 80));
  }
  const all = sentences(text);
  assert.ok(all.some((s) => s.includes("Pass `monotonic_gate: true` on every new `" + call + "`")), name + " passes the flag on every new " + call);
  assert.ok(all.some((s) => /freshly created run's result[^.]*does not echo `monotonic_gate: true`[^.]*stop before/.test(s)), name + " stops when a fresh run does not echo it");
  assert.ok(all.some((s) => s.includes("`resumed: true`") && /no stop|never stopped/.test(s)), name + " does not stop a resumed run");
  assert.match(text, /`test_hardening: true`/, name + " documents test_hardening");
  assert.match(text, /fix-only[^\n]*scope lock/i, name + " documents the fix-only scope lock");
  assert.match(text, /`gate_scope\.fix_only: true`/, name + " names the lock's gate_scope flag");
}

const CLAIMS = ["AC-1"];
const RECEIPT = { argv: ["curl", "-s", "http://localhost:4000/sync"], line: "change applied: 0" };
const REACH = { entry_point: "GET /sync", callers: "a signed-in member", preconditions: [{ state: "a pending change", ref: "src/app1.mjs:41" }] };
const FIXED_LINE = "change applied: 1";
const CLAIM = { scope_kind: "requirement", scope_ref: "AC-1", trigger: "a sync applies a change", consequence: "the change is lost" };

async function receipt(gateId, claim, verdict = "verified", line = RECEIPT.line) {
  const dep = await tools.start_deployment.run({ run_id: gateId });
  try {
    const got = await tools.run_claim_check.run({ run_id: gateId, deployment_id: dep.deployment_id, claim, service: "web", argv: RECEIPT.argv, expected: line, verdict, observation: "fixture check", level: "unit" });
    assert.equal(got.outcome, verdict, JSON.stringify(got));
    return got.evidence_id;
  } finally {
    await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep.deployment_id });
  }
}

function runShell(command, env) {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env: { ...process.env, ...env } });
    assert.equal(ran.status, 0, ran.stderr);
  } finally {
    if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved;
  }
}

async function landWave(run, task, executor, { receiptForTaskId = false } = {}) {
  await d.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: task }] });
  const lane = await d.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  runShell(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  if (receiptForTaskId) {
    const dep = await tools.start_deployment.run({ run_id: run.run_id, lane_id: lane.lane_id });
    try {
      const got = await tools.run_claim_check.run({ run_id: run.run_id, deployment_id: dep.deployment_id, claim: task, service: "web", argv: RECEIPT.argv, expected: RECEIPT.line, observation: "the fix holds", level: "unit" });
      assert.equal(got.outcome, "verified", JSON.stringify(got));
    } finally {
      await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: dep.deployment_id });
    }
  }
  const rec = await d.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  await d.attest(run, lane.lane_id, task);
  const merged = await d.merge(run);
  assert.deepEqual(merged.conflicts ?? [], [], JSON.stringify(merged));
}

function promptFor(gate, lane) {
  const file = path.join(root, "gate-" + gate.cycle + "-" + lane.lane + ".md");
  write(file, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
  return file;
}
const reviewLine = (rev, findings) => "SPEC_FLOW_REVIEW " + JSON.stringify({ schema_version: 1, reviewed_revision: rev, findings }) + "\n";

async function voteClean(gate) {
  for (const lane of gate.gate_lanes) {
    const a = await d.call("assign_task", { run_id: gate.gate_run_id, lane: lane.lane, prompt_file: promptFor(gate, lane) });
    write(a.output_file, reviewLine(gate.snapshot, []) + (lane.role === "attack" ? "" : "VERDICT: SHIP\n"));
    await d.call("record_result", { run_id: gate.gate_run_id, lane: lane.lane, exit_code: 0 });
  }
}

function submitInOrder(laneConfig, reviews) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, SPEC_LANE_CONFIG: laneConfig };
    delete env.REVIEW_TRACKER_NO_STDIO;
    const child = spawn(process.execPath, [SERVER, "--lane"], { env, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    let sent = 0;
    const next = () => {
      const args = reviews[sent++];
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: sent, method: "tools/call", params: { name: "submit_review", arguments: args } }) + "\n");
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      out += chunk;
      const got = out.split("\n").filter(Boolean);
      if (got.length === reviews.length) { child.kill(); resolve(got.map((l) => JSON.parse(l)).sort((x, y) => x.id - y.id)); }
      else if (got.length === sent) next();
    });
    child.on("error", reject);
    next();
  });
}
const refusal = (res) => (res.result?.isError ? res.result.content[0].text : null);
function accepted(res) {
  assert.equal(res.error, undefined, JSON.stringify(res));
  assert.notEqual(res.result?.isError, true, JSON.stringify(res));
  const { accepted, findings, final_line } = JSON.parse(res.result.content[0].text);
  return { accepted, findings, final_line };
}

test("P-9.1 both stage skills opt every new run into monotonic_gate and stop on a missing echo, and a two-wave adaptive-v1 runtime build converges through a locked fix-only gate to close complete", async () => {
  assertSkillOptsIn("spec-ralplan", "create_run");
  assertSkillOptsIn("spec-ralph", "create_impl_run");

  const answer = (line) => ({ exec: [...execRules(CLAIMS), { when: RECEIPT.argv.join(" "), stdout: line + "\n" }] });
  const docker = installFakeDocker(root, answer(RECEIPT.line));
  const repo = makeRepo(root, "repo", { stateDir, files: { "README.md": "fixture\n" } });
  const plan = path.join(root, "build.plan.md");
  write(plan, planText({ steps: 1 }));
  const params = { monotonic_gate: true, reachability_rules: true, review_policy: "adaptive-v1", review_boundary_interval: 1, repro_citations: false, lane_iter_cap: 1 };
  const run = await createNewRulesBuild(tools, root, { repo, plan, plan_opts: { steps: 1 }, runtime: runtimeFor(CLAIMS), params });
  assert.equal(run.monotonic_gate, true);
  assert.equal(run.reachability_rules, true);
  assert.notEqual(run.resumed, true);
  const state = () => read(run.state_file);

  await landWave(run, "T-1", "mkdir -p src && echo ok > src/f1.txt && seq 1 40 > src/app1.mjs && git add -A && git commit -qm f1");
  const g1 = await d.call("open_wave_gate", { run_id: run.run_id });
  assert.equal(g1.gate_scope.scope, "full", JSON.stringify(g1.gate_scope));
  assert.equal(Object.hasOwn(g1.gate_scope, "fix_only"), false);
  const gateId = g1.gate_run_id;
  await voteClean(g1);
  const f1 = await d.call("ledger_add", { run_id: gateId, severity: "MAJOR", lane: g1.gate_lanes.find((l) => l.role !== "verify").lane, description: "src/app1.mjs:1 the sync drops the change", evidence: "ran the sync", ...CLAIM });
  assert.equal(f1.id, "F-001");
  const defectReceipt = await receipt(gateId, f1.id);
  await d.call("adjudicate", { run_id: gateId, finding_id: f1.id, disposition: "ADOPTED", evidence: defectReceipt });
  const rec1 = await d.call("record_wave_gate", { run_id: run.run_id });
  assert.equal(rec1.gate, "HELD", JSON.stringify(rec1));
  assert.deepEqual(rec1.adopted, ["F-001"]);
  assert.equal(rec1.new_tasks.length, 1);
  const fixTask = rec1.new_tasks[0];
  assert.equal(state().tasks.find((t) => t.id === fixTask).source, "gate-finding");

  await landWave(run, fixTask, "seq 1 45 > src/app1.mjs && git add -A && git commit -qm fix", { receiptForTaskId: true });
  docker.setControl(answer(FIXED_LINE));
  const g2 = await d.call("open_wave_gate", { run_id: run.run_id });
  assert.equal(g2.gate_run_id, gateId);
  assert.equal(g2.gate_scope.scope, "light", JSON.stringify(g2.gate_scope));
  assert.equal(g2.gate_scope.fix_only, true, JSON.stringify(g2.gate_scope));
  assert.deepEqual(g2.gate_lanes.map((l) => l.role), ["verify"]);
  const verify = g2.gate_lanes[0];
  assert.match(verify.prompt_skeleton, /## Scope of this cycle: fix-only verification \(scope lock\)/);
  assert.deepEqual(g2.carried_findings.map((f) => [f.finding_id, f.task_id]), [["F-001", fixTask]]);
  const fixedReceipt = await receipt(gateId, "F-001", "contradicted", FIXED_LINE);
  await d.call("adjudicate", { run_id: gateId, finding_id: "F-001", disposition: "ADOPTED", force: true, cycle_fixed: g2.cycle, evidence: defectReceipt, note: fixTask + " landed the fix" });

  const a = await d.call("assign_task", { run_id: gateId, lane: verify.lane, prompt_file: promptFor(g2, verify) });
  const cfg = JSON.parse(fs.readFileSync(a.lane_config, "utf8"));
  assert.equal(cfg.fix_locked, true);
  const rev = cfg.target?.snapshot ?? g2.snapshot;
  const finding = (extra) => ({ local_id: "D1", severity: "MAJOR", realism: "EXPECTED", description: "src/app1.mjs:2 the retry count is not pinned", evidence: "read src/app1.mjs", fix: "pin it", ...CLAIM, reachability: REACH, ...extra });
  const review = (...findings) => ({ schema_version: 1, reviewed_revision: rev, findings });
  const [coverage, outside, regression] = await submitInOrder(a.lane_config, [
    review(finding({ coverage: true, diff_scope: "IN-DIFF" })),
    review(finding({ diff_scope: "OUTSIDE-DIFF" })),
    review(finding({ local_id: "R1", description: "src/app1.mjs:41 the fix drops the change again", diff_scope: "IN-DIFF" })),
  ]);
  assert.match(refusal(coverage) ?? "", /no new MAJOR coverage/);
  assert.match(refusal(outside) ?? "", /no new OUTSIDE-DIFF MAJOR/);
  assert.deepEqual(accepted(regression), { accepted: true, findings: 1, final_line: "VERDICT: FIX-FIRST (1 must-fix)" });
  const spooled = JSON.parse(fs.readFileSync(cfg.spool, "utf8"));
  assert.deepEqual(spooled.review.findings.map((f) => [f.local_id, f.severity, f.diff_scope]), [["R1", "MAJOR", "IN-DIFF"]]);
  write(a.output_file, "VERDICT: FIX-FIRST (1 must-fix)\n");
  await d.call("record_result", { run_id: gateId, lane: verify.lane, exit_code: 0 });
  const tracker = () => read(tools.get_run.run({ run_id: gateId }).tracker_file);
  const ingested = tracker().lanes[verify.lane].results.at(-1);
  assert.equal(ingested.review_source, "submit_review");
  assert.deepEqual(ingested.review_reconciliation.findings.map((f) => [f.local_id, f.severity, f.diff_scope]), [["R1", "MAJOR", "IN-DIFF"]]);

  const reg = await d.call("ledger_add", { run_id: gateId, severity: "MAJOR", lane: verify.lane, scope: "in_diff", description: "src/app1.mjs:41 the fix drops the change again", evidence: "read src/app1.mjs", ...CLAIM, reachability: REACH });
  await d.call("reconcile_review", { run_id: gateId, lane: verify.lane, resolutions: [{ local_id: "R1", disposition: "new", finding_id: reg.id, evidence: "recorded as " + reg.id }] });
  assert.ok(tracker().findings.some((f) => f.id === reg.id && f.severity === "MAJOR"), reg.id + " is in the ledger");
  const held = d.call("gate_status", { run_id: gateId });
  assert.equal(held.gate, "HELD", JSON.stringify(held.reasons));
  assert.ok(held.reasons.some((r) => r.includes(reg.id)), reg.id + " holds the gate: " + JSON.stringify(held.reasons));
  assert.ok(!(held.capped_non_blocking ?? []).some((x) => x.id === reg.id), "an IN-DIFF regression is never capped: " + JSON.stringify(held.capped_non_blocking));
  const refuted = await receipt(gateId, reg.id, "contradicted", FIXED_LINE);
  await d.call("adjudicate", { run_id: gateId, finding_id: reg.id, disposition: "ADJUDICATED-INVALID", evidence: refuted, note: "the sync applies the change on the merged head" });

  const [clean] = await submitInOrder(a.lane_config, [review()]);
  assert.deepEqual(accepted(clean), { accepted: true, findings: 0, final_line: "VERDICT: SHIP" });

  await d.call("attest", { run_id: gateId, lane: verify.lane, attestations: [{ finding_id: "F-001", stance: "FIXED", evidence: fixedReceipt }] });
  const capped = await d.call("ledger_add", { run_id: gateId, severity: "MAJOR", lane: verify.lane, coverage: true, description: "src/app1.mjs:3 the backoff is not pinned by a test", evidence: "read src/app1.mjs", ...CLAIM });

  const status = d.call("gate_status", { run_id: gateId });
  assert.equal(status.gate, "OPEN", JSON.stringify(status.reasons));
  assert.ok(status.capped_non_blocking.some((x) => x.id === capped.id && x.capped_reason === "fix_lock"), JSON.stringify(status.capped_non_blocking));
  const f001 = read(tools.get_run.run({ run_id: gateId }).tracker_file).findings.find((f) => f.id === "F-001");
  assert.ok(f001.attestations.some((x) => x.stance === "FIXED"), JSON.stringify(f001.attestations));

  const next = d.call("next_action", { run_id: gateId });
  assert.equal(next.now?.[0]?.tool, "record_wave_gate", JSON.stringify(next));
  assert.ok(!(next.now ?? []).some((s) => s.tool === "adjudicate"), JSON.stringify(next.now));

  const [handoff] = next.now;
  assert.deepEqual(handoff.args, { run_id: run.run_id }, JSON.stringify(handoff));
  const rec2 = await d.call(handoff.tool, handoff.args);
  assert.equal(rec2.gate, "OPEN", JSON.stringify(rec2.reasons));
  assert.deepEqual(rec2.new_tasks, []);
  assert.ok(!rec2.adopted.includes(capped.id), JSON.stringify(rec2.adopted));
  assert.deepEqual(rec2.adopted, ["F-001"]);
  assert.deepEqual(state().waves.at(-1).gate.capped_settled, [capped.id]);

  const closed = await d.call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
  assert.equal(closed.status, "closed", JSON.stringify(closed));
  assert.equal(closed.outcome, "complete", JSON.stringify(closed));
  assert.deepEqual(closed.open_risks, [], JSON.stringify(closed));
  assert.ok(state().tasks.every((t) => t.status === "done"), JSON.stringify(state().tasks.map((t) => [t.id, t.status])));
});

function pins(args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, args, { env, encoding: "utf8", timeout: 600000 });
}

const BASELINE_AT_B42A428 = {
  "repro": [
    "repro-container-credit.test.mjs",
    "repro-container-e2e.test.mjs",
    "repro-container-untracked.test.mjs",
    "repro-container-validate.test.mjs",
    "repro-disposition.test.mjs",
    "repro-evidence-file-failure.test.mjs",
    "repro-evidence.test.mjs",
    "repro-guidance.test.mjs",
    "repro-handover.test.mjs",
    "repro-merge-go-cache.test.mjs",
    "repro-merge-go-unknown-count.test.mjs",
    "repro-merge-landing-entry.test.mjs",
    "repro-merge-manifest.test.mjs",
    "repro-merge-node.test.mjs",
    "repro-merge-strict.test.mjs",
    "repro-node-default-wrapper-count.test.mjs",
    "repro-node-shared-isolation.test.mjs",
    "repro-node22-entry-file.test.mjs",
    "repro-open-risks.test.mjs",
    "repro-retire-finished.test.mjs",
    "repro-spec-cleanup-entry.test.mjs",
    "repro-spec-counter-output.test.mjs",
    "repro-spec-leading-space.test.mjs",
    "repro-spec-line-one-title.test.mjs",
    "repro-spec-multiline-title.test.mjs",
    "repro-spec-tap-like-stdout.test.mjs",
    "repro-spec-wrapper-output.test.mjs",
    "repro-store.test.mjs",
    "repro-tap-cleanup-status.test.mjs",
    "repro-wrapped-dot-exit-code.test.mjs",
  ],
  "reach": [
    "reach-adoption-paths.test.mjs",
    "reach-disagreement.test.mjs",
    "reach-f034-replay.test.mjs",
    "reach-field.test.mjs",
    "reach-gate-task-acs.test.mjs",
    "reach-skill-text.test.mjs",
    "reach-static-receipt.test.mjs",
    "reach-static-refusal.test.mjs",
  ],
  "build-loop": [
    "build-loop-accept.test.mjs",
    "build-loop-realism.test.mjs",
    "build-loop-vendored-commit.test.mjs",
    "build-loop-vendored-linebreak.test.mjs",
    "build-loop-vendored-prestaged.test.mjs",
    "build-loop-vendored-removed-prefix.test.mjs",
  ],
  "routing": [
    "routing-ac01.test.mjs",
    "routing-ac02.test.mjs",
    "routing-ac03.test.mjs",
    "routing-ac04.test.mjs",
    "routing-ac05.test.mjs",
    "routing-ac06.test.mjs",
    "routing-ac07.test.mjs",
    "routing-ac09.test.mjs",
    "routing-ac10.test.mjs",
    "routing-ac11.test.mjs",
    "routing-ac12-brief-regression.test.mjs",
    "routing-ac12.test.mjs",
    "routing-ac13.test.mjs",
    "routing-ac14.test.mjs",
    "routing-ac15.test.mjs",
    "routing-ac16.test.mjs",
    "routing-ac17-pin-credit-repro.test.mjs",
    "routing-ac17.test.mjs",
    "routing-ac18.test.mjs",
    "routing-ac19.test.mjs",
    "routing-ac20.test.mjs",
    "routing-attestation-stamps.test.mjs",
    "routing-calibration-request-state.test.mjs",
    "routing-cli-drain.test.mjs",
    "routing-cli-tracker-format.test.mjs",
    "routing-counterfactual-pipe-drain.test.mjs",
    "routing-derive.test.mjs",
    "routing-empty-impl-summary.test.mjs",
    "routing-export-pipe-drain.test.mjs",
    "routing-pin-runner.test.mjs",
    "routing-policy-creation.test.mjs",
    "routing-policy-version.test.mjs",
    "routing-pr77-fixes.test.mjs",
    "routing-recovered-attestation-tier-floor.test.mjs",
    "routing-replay-ambiguous-reason.test.mjs",
    "routing-replay-null-answer.test.mjs",
    "routing-replay-reason-tamper.test.mjs",
    "routing-replay-reasons.test.mjs",
    "routing-replay-request-failure-tamper.test.mjs",
    "routing-repro-ac14-duplicate-executor.test.mjs",
    "routing-repro-build-fixed-attester-lock.test.mjs",
    "routing-repro-c2-exit-with-clean-summary.test.mjs",
    "routing-repro-confidence.test.mjs",
    "routing-repro-decide-invalid-menu-effort.test.mjs",
    "routing-repro-emergency-throw.test.mjs",
    "routing-repro-error-fallback.test.mjs",
    "routing-repro-executor-attestation-diffstat.test.mjs",
    "routing-repro-fallback-rules-pick.test.mjs",
    "routing-repro-falsy-read-error.test.mjs",
    "routing-repro-fixed-defect-reattest.test.mjs",
    "routing-repro-fixed-reason-priority.test.mjs",
    "routing-repro-fixed-reason-with-unreadable-fact.test.mjs",
    "routing-repro-fixtures-in-ordinary-shard.test.mjs",
    "routing-repro-full-gate-scope.test.mjs",
    "routing-repro-malformed-http-probabilities.test.mjs",
    "routing-repro-malformed-live-answer.test.mjs",
    "routing-repro-menu-model-reread.test.mjs",
    "routing-repro-missing-fixed-effort.test.mjs",
    "routing-repro-missing-http-score-probabilities.test.mjs",
    "routing-repro-missing-http-score-type.test.mjs",
    "routing-repro-mistyped-protected-fact.test.mjs",
    "routing-repro-null-fake-score.test.mjs",
    "routing-repro-null-menu.test.mjs",
    "routing-repro-null-protected-path.test.mjs",
    "routing-repro-null-score-probabilities.test.mjs",
    "routing-repro-null-vendor.test.mjs",
    "routing-repro-ordinary-node22.test.mjs",
    "routing-repro-payload.test.mjs",
    "routing-repro-pin-run-no-partial-credit.test.mjs",
    "routing-repro-plan-review-gate-fields.test.mjs",
    "routing-repro-plan-review-gate-getters.test.mjs",
    "routing-repro-policy-precision.test.mjs",
    "routing-repro-previous-fixed-executor.test.mjs",
    "routing-repro-readme-fallback.test.mjs",
    "routing-repro-readme-payload.test.mjs",
    "routing-repro-resume-saved-vendors.test.mjs",
    "routing-repro-retry.test.mjs",
    "routing-repro-review-retry-kill-switch.test.mjs",
    "routing-repro-review-stakes-fence.test.mjs",
    "routing-repro-revoked-facts.test.mjs",
    "routing-repro-run-executor-menu.test.mjs",
    "routing-repro-unlisted-state-getter.test.mjs",
    "routing-repro-unreadable-fixed-model.test.mjs",
    "routing-requestless-fallback-summary.test.mjs",
  ],
  "core": [
    "adaptive-empty-wave.test.mjs",
    "discretionary-budget.test.mjs",
    "release.test.mjs",
  ],
};

const SENTINELS = ["release.test.mjs", "reach-skill-text.test.mjs", "reach-f034-replay.test.mjs", "routing-repro-full-gate-scope.test.mjs", "repro-open-risks.test.mjs"];

test("P-9.2 the baseline inventory covers the five families, the sentinels pass through --verify-files, and missing, testless and all-skipped inputs exit 1", async () => {
  const { BASELINE, KNOWN_RED } = await import("./monotonic-pins.mjs");
  assert.deepEqual(Object.fromEntries(Object.entries(BASELINE).map(([family, files]) => [family, [...files].sort()])), BASELINE_AT_B42A428);
  const counts = Object.fromEntries(Object.entries(BASELINE).map(([family, files]) => [family, files.length]));
  assert.deepEqual(counts, { repro: 30, reach: 8, "build-loop": 6, routing: 84, core: 3 });
  const all = Object.values(BASELINE).flat();
  assert.equal(all.length, 131);
  assert.equal(new Set(all).size, 131);
  assert.deepEqual([...KNOWN_RED].sort(), ["build-loop-e2e.test.mjs", "build-loop-next-hint.test.mjs"]);
  for (const red of KNOWN_RED) assert.ok(!all.includes(red), red + " stays out of the baseline");
  for (const [family, files] of Object.entries(BASELINE)) {
    for (const f of files) {
      assert.ok(fs.existsSync(path.join(HERE, f)), f + " exists");
      if (family !== "core") assert.ok(f.startsWith(family + "-"), f + " belongs to " + family);
    }
  }
  for (const s of SENTINELS) assert.ok(all.includes(s), s + " is a baseline file");
  assert.match(fs.readFileSync(SERVER, "utf8"), /^const SERVER_VERSION = "1\.33\.0";/m);

  const sentinels = pins([PINS, "--verify-files", ...SENTINELS.map((f) => path.join(HERE, f))]);
  assert.equal(sentinels.status, 0, sentinels.stdout + sentinels.stderr);
  const okLines = sentinels.stdout.split("\n").filter((l) => l.startsWith("ok "));
  for (const s of SENTINELS) assert.ok(okLines.some((l) => l.startsWith("ok " + path.join(HERE, s) + " (")), s + " is credited: " + sentinels.stdout);
  assert.match(sentinels.stdout, /^# fail 0$/m);

  const copy = path.join(root, "pins-copy");
  fs.mkdirSync(path.join(copy, "test"), { recursive: true });
  fs.mkdirSync(path.join(copy, "server"));
  fs.symlinkSync(path.join(HERE, "../server/node_modules"), path.join(copy, "server", "node_modules"), "dir");
  fs.copyFileSync(PINS, path.join(copy, "test", "monotonic-pins.mjs"));
  for (const f of BASELINE["build-loop"]) if (f !== "build-loop-accept.test.mjs") fs.copyFileSync(path.join(HERE, f), path.join(copy, "test", f));
  const family = pins([path.join(copy, "test", "monotonic-pins.mjs"), "--verify-family", "build-loop"]);
  assert.equal(family.status, 1, family.stdout + family.stderr);
  assert.match(family.stderr, /missing file: .*build-loop-accept\.test\.mjs/);

  const testless = pins([PINS, "--verify-files", path.join(HERE, "../server/gate-model.mjs")]);
  assert.equal(testless.status, 1, testless.stdout + testless.stderr);
  assert.match(testless.stderr, /gate-model\.mjs: no passing test/);

  const skipped = path.join(root, "all-skipped.test.mjs");
  fs.writeFileSync(skipped, 'import { test } from "node:test";\ntest.skip("skipped one", () => {});\ntest("skipped two", { skip: true }, () => {});\ntest.todo("todo one", () => {});\n');
  const allSkipped = pins([PINS, "--verify-files", skipped]);
  assert.equal(allSkipped.status, 1, allSkipped.stdout + allSkipped.stderr);
  assert.match(allSkipped.stderr, /all-skipped\.test\.mjs: no passing test/);

  const absent = path.join(HERE, "no-such-monotonic-sentinel.test.mjs");
  const missing = pins([PINS, "--verify-files", path.join(HERE, "release.test.mjs"), absent]);
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.match(missing.stderr, /missing file: .*no-such-monotonic-sentinel\.test\.mjs/);
});
