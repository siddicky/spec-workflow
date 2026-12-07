// The deferred Verification lifecycle (AC-9, AC-10, AC-12): a deferred obligation joins the merge that lands its producer
// (checks.activated_verification) and every later one, waits outside manifest.checks until then (deferred_verification),
// is blocked when its path is still missing after its producer landed, stays deferred when the producer's lane does not
// merge, is judged absolutely on host and container, and keeps its claim and one derived disposition across reloads and
// head changes. In-process, with the fake docker in the container and real lane / merge runners under scripted executors.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, read, git, makeRepo, checkFor, execRules, installFakeDocker, receiptsOf, createNewRulesBuild, drivers, refused } from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-deferred-lifecycle-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions"),
});
const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const dock = installFakeDocker(root, {});

const SCRIPT = "bash scripts/x/check.sh";
const SCRIPT_PATH = "scripts/x/check.sh";

function installLaunchRecorder() {
  const dir = path.join(root, "launch-recorder");
  const log = path.join(dir, "launches.log");
  const realBash = spawnSync("/bin/sh", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();
  write(path.join(dir, "bash"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${realBash}' "$@"\n`);
  fs.chmodSync(path.join(dir, "bash"), 0o755);
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
  const launches = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter((l) => l === SCRIPT_PATH).length : 0);
  const probe = path.join(dir, "probe");
  write(path.join(probe, SCRIPT_PATH), "#!/bin/sh\nexit 0\n");
  const seen = launches();
  const ran = spawnSync("/bin/sh", ["-c", SCRIPT], { cwd: probe, env: process.env, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(launches(), seen + 1, "the launch recorder sees a host launch of the script");
  return launches;
}
const hostLaunches = installLaunchRecorder();
const EXISTING = "bash scripts/existing.sh";
const TYPECHECK = "npm run typecheck";
const RED_TSC = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.\nFound 1 error.\n";
const FAIL_T1 = "TAP version 13\nnot ok 1 - t1\n1..1\n# tests 1\n# pass 0\n# fail 1\n";

// A plan of numbered steps; step i declares `src/f<i>.txt` plus its `files`, and its AC checks that file.
function planFile(name, steps, verification) {
  const body = steps.map((st, i) => `### Step ${i + 1}. Add file ${i + 1}\nDepends on: ${st.depends ?? "none"}\nFiles: ${[`src/f${i + 1}.txt`, ...(st.files ?? [])].map((f) => `\`${f}\``).join(", ")}\n`).join("\n");
  const rows = steps.map((_, i) => `| AC-${i + 1} | ${i + 1} | [static_assertion] [new] \`test -f src/f${i + 1}.txt\` |`).join("\n");
  const file = path.join(root, `${name}.plan.md`);
  write(file, `# lifecycle fixture\n> Status: APPROVED by user on 2026-12-04\n\n## Steps\n\n${body}\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${rows}\n\n## Verification\n\n${verification.map((v) => `- ${v}`).join("\n")}\n`);
  return file;
}

// A host script that logs each run to `log` and prints what `mode` holds (`ok`, or `fail`: the t1 failure, exit 1).
function scriptText(log, mode) {
  return `#!/bin/sh\necho run >> '${log}'\nif [ "$(cat '${mode}' 2>/dev/null)" = fail ]; then printf '%s' '${FAIL_T1}'; exit 1; fi\necho check ok\n`;
}
function scriptFixture(name) {
  const dir = path.join(root, `script-${name}`);
  const log = path.join(dir, "runs.log");
  const mode = path.join(dir, "mode");
  write(path.join(dir, "check.sh"), scriptText(log, mode));
  return { dir, template: path.join(dir, "check.sh"), log, mode, runs: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0), setMode: (m) => write(mode, m) };
}
// a fake `npm` printing the red-on-base tsc log on every run
function redNpm() {
  const dir = path.join(root, "npm-red");
  write(path.join(dir, "npm"), `#!/bin/sh\nprintf '%s' '${RED_TSC}'\nexit 2\n`);
  fs.chmodSync(path.join(dir, "npm"), 0o755);
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
}

async function build(name, { steps, verification, cmds, files = {}, probes = {}, recipeOverrides = {} }) {
  const repo = makeRepo(root, name, { stateDir, files, recipeOverrides });
  const plan = planFile(name, steps, verification);
  const claims = [...steps.map((_, i) => `AC-${i + 1}`), ...cmds.map(commandClaim)];
  const run = await createNewRulesBuild(tools, root, {
    repo, plan, runtime: { checks: Object.fromEntries(claims.map((c) => [c, checkFor(c)])) },
    params: { preflight_verification: true }, probes: Object.fromEntries(Object.entries(probes).map(([cmd, p]) => [commandClaim(cmd), p])),
  });
  dock.setControl({ exec: execRules(claims) });
  return { repo, run, claims };
}

const writeFile = (n) => `mkdir -p src && echo ${n} > src/f${n}.txt`;
const withScript = (fx, n, target = "scripts/x/check.sh") => `${writeFile(n)} && mkdir -p ${path.dirname(target)} && cp '${fx.template}' ${target} && chmod +x ${target}`;
async function landLane(run, task, executor) {
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: task }] });
  const { lane } = await D.iterate(run, task, executor);
  await D.attest(run, lane.lane_id, task);
  return lane;
}
const manifestOf = (assigned) => read(assigned.manifest_file);
const obligationsOf = async (run) => (await D.call("impl_status", { run_id: run.run_id })).verification_obligations;
const obligation = async (run, claim) => (await obligationsOf(run)).find((o) => o.claim === claim);
const latestReceipt = (run, claim) => receiptsOf(stateDir, run.run_id).filter((r) => r.claim === claim).sort((a, b) => a.finished_at.localeCompare(b.finished_at)).at(-1);
const hostCalls = (before) => dock.calls().slice(before).filter((c) => c.sub === "exec");

// impl_status from a fresh process on the same state directory: the tracker reloaded
function reloadedStatus(run) {
  const script = `const { tools } = await import(${JSON.stringify(path.join(TRACKER, "server", "review-tracker.mjs"))}); const r = await tools.impl_status.run({ run_id: ${JSON.stringify(run.run_id)} }); process.stdout.write(JSON.stringify(r.verification_obligations));`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8", timeout: 120000 });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

test("P-9.1 the merge that lands the producer runs the deferred script, verifies it, and every later merge runs it again", async () => {
  redNpm();
  const fx = scriptFixture("p91");
  const claim = commandClaim(SCRIPT);
  const { run } = await build("p91", {
    steps: [{ files: ["scripts/x/check.sh"] }, { depends: "step 1" }],
    verification: [`\`${TYPECHECK}\``, `\`${SCRIPT}\``], cmds: [TYPECHECK, SCRIPT], probes: { [TYPECHECK]: { exit: 2, output: RED_TSC } },
  });
  const claims = ["AC-1", "AC-2", commandClaim(TYPECHECK), claim];
  dock.setControl({ exec: [{ when: `web echo ${commandClaim(TYPECHECK)}: ok`, status: 2, stdout: RED_TSC }, ...execRules(claims.filter((c) => c !== commandClaim(TYPECHECK)))] });
  assert.equal((await obligation(run, claim)).disposition, "deferred");
  await landLane(run, "T-1", withScript(fx, 1));
  const wave1 = await D.assignMerge(run);
  const m1 = manifestOf(wave1);
  assert.deepEqual(m1.checks.activated_verification.map((o) => o.claim), [claim], JSON.stringify(m1.checks));
  assert.equal(m1.checks.activated_verification[0].strategy, "absolute");
  assert.equal(m1.deferred_verification, undefined);
  assert.ok(!m1.checks.verification.some((v) => v.cmd === SCRIPT), "the script is not in the base-baselined Verification list");
  const rec1 = await D.call("record_wave_merge", { run_id: run.run_id });
  assert.equal(rec1.all_checks_passed, true, JSON.stringify(rec1));
  assert.equal(fx.runs(), 1, "the merge ran the script once on the merged head");
  assert.equal(read(run.state_file).verification_baseline.checks.some((b) => b.cmd === SCRIPT), false, "the script never ran in the base baseline");
  const after1 = await obligation(run, claim);
  assert.equal(after1.disposition, "verified", JSON.stringify(after1));
  assert.equal(after1.evidence_id, latestReceipt(run, claim).evidence_id);
  await D.gateReview(run);

  await landLane(run, "T-2", writeFile(2));
  const wave2 = await D.assignMerge(run);
  assert.deepEqual(manifestOf(wave2).checks.activated_verification.map((o) => o.claim), [claim]);
  const rec2 = await D.call("record_wave_merge", { run_id: run.run_id });
  assert.equal(rec2.all_checks_passed, true, JSON.stringify(rec2));
  assert.equal(fx.runs(), 2, "wave 2 ran the script again");
  assert.equal((await obligation(run, claim)).disposition, "verified");
});

test("P-9.2 a script produced in wave 2 waits outside the checks in wave 1 and keeps one claim and one disposition across a reload", async () => {
  const fx = scriptFixture("p92");
  const claim = commandClaim(SCRIPT);
  const { run } = await build("p92", { steps: [{}, { depends: "step 1", files: ["scripts/x/check.sh"] }], verification: [`\`${SCRIPT}\``], cmds: [SCRIPT] });
  await landLane(run, "T-1", writeFile(1));
  const assigned = await D.assignMerge(run);
  const m = manifestOf(assigned);
  assert.deepEqual(m.deferred_verification, [{ claim, cmd: SCRIPT, waiting_on: ["T-2"] }]);
  assert.equal(m.checks.activated_verification, undefined, "nothing in manifest.checks runs it");
  assert.equal(m.checks.deferred_verification, undefined);
  const rec = await D.call("record_wave_merge", { run_id: run.run_id });
  assert.equal(rec.all_checks_passed, true, JSON.stringify(rec));
  assert.equal(fx.runs(), 0);
  assert.equal((await obligation(run, claim)).disposition, "deferred");
  const stored = read(run.state_file).verification_obligations.find((o) => o.claim === claim);
  for (const view of [reloadedStatus(run), reloadedStatus(run)]) {
    const mine = view.filter((o) => o.cmd === SCRIPT);
    assert.equal(mine.length, 1, JSON.stringify(view));
    assert.equal(mine[0].claim, stored.claim);
    assert.equal(mine[0].disposition, "deferred");
    assert.deepEqual(mine[0].waiting_on, ["T-2"]);
  }
});

test("P-9.3 a producer that lands without the script blocks the row without running it, and complete is refused naming it", async () => {
  const claim = commandClaim(SCRIPT);
  const { run } = await build("p93", { steps: [{ files: ["scripts/x/check.sh"] }], verification: [`\`${SCRIPT}\``], cmds: [SCRIPT] });
  await landLane(run, "T-1", writeFile(1));
  const before = dock.calls().length;
  const launchesBefore = hostLaunches();
  const rec = await D.merge(run);
  assert.equal(rec.all_checks_passed, false);
  const row = read(run.state_file).waves.at(-1).merge.activated_verification.find((c) => c.claim === claim);
  assert.equal(row.blocked, "scripts/x/check.sh missing after T-1 landed");
  assert.equal(row.exit, null, "the command was not run");
  assert.equal(hostCalls(before).length, 0, "no container check ran");
  assert.equal(hostLaunches() - launchesBefore, 0, "the host never launched the blocked command");
  const o = await obligation(run, claim);
  assert.equal(o.disposition, "blocked");
  assert.equal(o.reason, "scripts/x/check.sh missing after T-1 landed");
  D.gateOpen(run);
  const message = await refused(D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" }));
  assert.match(message, /^complete refused: Verification obligation /);
  assert.ok(message.includes(claim) && message.includes("scripts/x/check.sh missing after T-1 landed"), message);
});

test("P-9.4 when the producer's lane conflicts, the obligation stays deferred and is not run in that merge", async () => {
  const fx = scriptFixture("p94");
  const claim = commandClaim(SCRIPT);
  const { repo, run } = await build("p94", { steps: [{ files: ["scripts/x/check.sh"] }], verification: [`\`${SCRIPT}\``], cmds: [SCRIPT] });
  await landLane(run, "T-1", withScript(fx, 1));
  const branch = read(run.state_file).integration_branch;
  const side = path.join(root, "p94-side");
  git(repo, "worktree", "add", "-q", side, branch);
  write(path.join(side, "scripts/x/check.sh"), `${scriptText(fx.log, fx.mode)}echo other\n`);
  write(path.join(side, "src/f1.txt"), "other\n");
  git(side, "add", ".");
  git(side, "commit", "-qm", "conflicting change");
  git(repo, "worktree", "remove", "--force", side);
  const before = dock.calls().length;
  const launchesBefore = hostLaunches();
  const assigned = await D.assignMerge(run);
  assert.deepEqual(manifestOf(assigned).checks.activated_verification.map((o) => o.claim), [claim], "assigned while T-1 was being merged");
  const result = read(assigned.result_path);
  assert.equal(result.conflicts.length, 1, JSON.stringify(result.conflicts));
  assert.deepEqual(result.activated_verification, [], "not run in the merge where its producer conflicted");
  await D.call("record_wave_merge", { run_id: run.run_id });
  assert.equal(fx.runs(), 0, "neither conflicting copy of the script ran");
  assert.equal(hostLaunches() - launchesBefore, 0, "the host never launched the conflicted command");
  assert.equal(hostCalls(before).filter((c) => JSON.stringify(c).includes(claim)).length, 0, "no container check ran the conflicted command");
  const o = await obligation(run, claim);
  assert.equal(o.disposition, "deferred", JSON.stringify(o));
});

test("P-9.5 a directly invoked script runs after its producer lands, and its receipt and disposition carry the stored claim", async () => {
  const cmd = "./scripts/x/check.sh";
  const fx = scriptFixture("p95");
  const { run } = await build("p95", { steps: [{ files: ["scripts/x/check.sh"] }], verification: [`\`${cmd}\``], cmds: [cmd] });
  const stored = read(run.state_file).verification_obligations.find((o) => o.cmd === cmd);
  assert.equal(stored.claim, commandClaim(cmd));
  assert.equal(stored.state, "deferred");
  await landLane(run, "T-1", withScript(fx, 1));
  const rec = await D.merge(run);
  assert.equal(rec.all_checks_passed, true, JSON.stringify(rec));
  assert.equal(fx.runs(), 1, "the merge ran ./scripts/x/check.sh");
  const receipt = latestReceipt(run, stored.claim);
  assert.equal(receipt.outcome, "verified");
  assert.equal(receipt.strategy, "absolute");
  const o = await obligation(run, stored.claim);
  assert.equal(o.disposition, "verified");
  assert.equal(o.claim, stored.claim);
  assert.equal(o.evidence_id, receipt.evidence_id);
});

test("P-9.6 a suffixed command waits for every named step across a reload, then runs once in the merge that lands the last", async () => {
  const fx = scriptFixture("p96");
  const claim = commandClaim(EXISTING);
  const { run } = await build("p96", {
    steps: [{}, {}, {}], verification: [`\`${EXISTING}\` after step 1, step 3`], cmds: [EXISTING],
    files: { "scripts/existing.sh": scriptText(fx.log, fx.mode) },
  });
  const stored = read(run.state_file).verification_obligations.find((o) => o.cmd === EXISTING);
  assert.deepEqual(stored.waiting_on, ["T-1", "T-3"]);
  await landLane(run, "T-1", writeFile(1));
  await D.merge(run);
  await D.gateReview(run);
  const reloaded = reloadedStatus(run).find((o) => o.cmd === EXISTING);
  assert.equal(reloaded.disposition, "deferred");
  assert.ok(reloaded.waiting_on.includes("T-3"));
  assert.match(reloaded.reason, /T-3/);
  assert.equal(fx.runs(), 0, "the script did not run in wave 1");
  await landLane(run, "T-3", writeFile(3));
  const rec = await D.merge(run);
  assert.equal(rec.all_checks_passed, true, JSON.stringify(rec));
  assert.equal(fx.runs(), 1, "wave 2 ran it exactly once");
  const receipt = latestReceipt(run, claim);
  assert.equal(receipt.claim, stored.claim);
  assert.equal(receipt.outcome, "verified");
  assert.equal((await obligation(run, claim)).disposition, "verified");
});

test("P-10.1 an activated command is judged absolutely on host and container, with no baseline for its claim", async () => {
  const claim = commandClaim(EXISTING);
  const probes = { [EXISTING]: { exit: 1, output: FAIL_T1 } };
  const noBaseline = (run) => {
    const s = read(run.state_file);
    assert.equal((s.verification_baseline_container ?? []).some((b) => b.claim === claim), false, "no container baseline for the claim");
    assert.equal((s.verification_baseline?.checks ?? []).some((b) => b.cmd === EXISTING), false, "no host baseline row for the command");
  };

  // (a) the host run fails with the probe's failure: failing, absolute, and no container check for this merge
  const a = scriptFixture("p101a");
  a.setMode("fail");
  const ra = await build("p101a", { steps: [{}], verification: [`\`${EXISTING}\` after step 1`], cmds: [EXISTING], files: { "scripts/existing.sh": scriptText(a.log, a.mode) }, probes });
  const probed = ra.run.preflight.environment.find((e) => e.kind === "verification" && e.item === EXISTING);
  assert.equal(probed.disposition, "deferred", "the probe failed with # fail 1 and the obligation preflighted deferred");
  await landLane(ra.run, "T-1", writeFile(1));
  const before = dock.calls().length;
  const rec = await D.merge(ra.run);
  assert.equal(rec.all_checks_passed, false);
  const row = read(ra.run.state_file).waves.at(-1).merge.activated_verification.find((c) => c.claim === claim);
  assert.equal(row.exit, 1);
  assert.equal(row.strategy, "absolute");
  assert.equal(row.new_sigs, undefined, "no delta judgement");
  assert.ok(!rec.preexisting.some((p) => p.cmd === EXISTING), "no delta credit");
  assert.ok(rec.failing.some((f) => f.cmd === EXISTING), JSON.stringify(rec.failing));
  assert.equal(hostCalls(before).length, 0, "no container exec for this merge");
  noBaseline(ra.run);

  // (b) the host run passes and the container fails with the same output: blocked, absolute, no baseline digest
  const b = scriptFixture("p101b");
  const rb = await build("p101b", { steps: [{}], verification: [`\`${EXISTING}\` after step 1`], cmds: [EXISTING], files: { "scripts/existing.sh": scriptText(b.log, b.mode) }, probes });
  dock.setControl({ exec: [{ when: `web echo ${claim}: ok`, status: 1, stdout: FAIL_T1 }, ...execRules(["AC-1"])] });
  await landLane(rb.run, "T-1", writeFile(1));
  await D.assignMerge(rb.run);
  await assert.rejects(D.call("record_wave_merge", { run_id: rb.run.run_id }), new RegExp(claim));
  const receipt = latestReceipt(rb.run, claim);
  assert.equal(receipt.outcome, "blocked");
  assert.equal(receipt.strategy, "absolute");
  assert.equal(Object.hasOwn(receipt, "baseline_digest"), false);
  noBaseline(rb.run);
});

test("P-12.1 a receipt from an earlier head is not counted once the script changes: pending until the new head's receipt", async () => {
  const fx = scriptFixture("p121");
  const claim = commandClaim(SCRIPT);
  const { run } = await build("p121", { steps: [{ files: ["scripts/x/check.sh"] }, { depends: "step 1" }], verification: [`\`${SCRIPT}\``], cmds: [SCRIPT] });
  await landLane(run, "T-1", withScript(fx, 1));
  await D.merge(run);
  const h1 = read(run.state_file).integration_head;
  const first = await obligation(run, claim);
  assert.equal(first.disposition, "verified");
  const e1 = first.evidence_id;
  assert.deepEqual(Object.values(receiptsOf(stateDir, run.run_id).find((r) => r.evidence_id === e1).source.heads), [h1]);
  await D.gateReview(run);

  await landLane(run, "T-2", `${writeFile(2)} && echo 'echo changed' >> scripts/x/check.sh`);
  const assigned = await D.assignMerge(run);
  const h2 = read(assigned.result_path).head_sha;
  assert.notEqual(h2, h1);
  const between = await obligation(run, claim);
  assert.equal(between.disposition, "pending", JSON.stringify(between));
  assert.equal(between.evidence_id, undefined, "the H1 receipt is not counted");
  await D.call("record_wave_merge", { run_id: run.run_id });
  const after = await obligation(run, claim);
  assert.equal(after.disposition, "verified", JSON.stringify(after));
  assert.notEqual(after.evidence_id, e1, "the H1 receipt is still not counted");
  const e2 = receiptsOf(stateDir, run.run_id).find((r) => r.evidence_id === after.evidence_id);
  assert.deepEqual(Object.values(e2.source.heads), [h2]);
});

test("a one-wave build whose only task produces the script closes complete", async () => {
  const fx = scriptFixture("one-wave");
  const claim = commandClaim(SCRIPT);
  const { run } = await build("one-wave", { steps: [{ files: ["scripts/x/check.sh"] }], verification: [`\`${SCRIPT}\``], cmds: [SCRIPT] });
  await landLane(run, "T-1", withScript(fx, 1));
  const rec = await D.merge(run);
  assert.equal(rec.all_checks_passed, true, JSON.stringify(rec));
  await D.gateReview(run);
  const status = await D.call("impl_status", { run_id: run.run_id });
  assert.deepEqual(status.completion_blockers, []);
  assert.equal(status.verification_obligations.find((o) => o.claim === claim).disposition, "verified");
  const closed = await D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" });
  assert.equal(closed.outcome, "complete");
});

test("a lone failing activated host check stores its failure lines with the recipe's secret redacted", async () => {
  const secret = "sentinel-coral-7731";
  const claim = commandClaim(SCRIPT);
  const fx = scriptFixture("secret");
  const leaking = path.join(fx.dir, "leak.sh");
  write(leaking, `#!/bin/sh\nprintf '%s\\n' 'src/login.ts(3,7): error TS2322: login rejected for ${secret}' 'Found 1 error.'\nexit 1\n`);
  const { run } = await build("secret", {
    steps: [{ files: ["scripts/x/check.sh"] }], verification: [`\`${SCRIPT}\``], cmds: [SCRIPT],
    files: { ".gitignore": "deploy.secret\n", "deploy.secret": `${secret}\n` }, recipeOverrides: { secret_files: ["deploy.secret"] },
  });
  await landLane(run, "T-1", `${writeFile(1)} && mkdir -p scripts/x && cp '${leaking}' scripts/x/check.sh && chmod +x scripts/x/check.sh`);
  const rec = await D.merge(run);
  assert.equal(rec.all_checks_passed, false);
  const merge = read(run.state_file).waves.at(-1).merge;
  assert.ok(merge.verification.every((c) => c.exit === 0), "every ordinary Verification row passed");
  const row = merge.activated_verification.find((c) => c.claim === claim);
  assert.equal(row.exit, 1);
  assert.ok(row.sigs.some((sig) => sig.includes("[redacted]")), JSON.stringify(row.sigs));
  assert.equal(fs.readFileSync(run.state_file, "utf8").includes(secret), false, "no raw secret in tracker state");
});

test("P-4.1 a zero-exit activated host check refused for Git absence gets a fix task whose last output has the secret redacted", async () => {
  const secret = "sentinel-amber-4417";
  const claim = commandClaim(SCRIPT);
  const fx = scriptFixture("git-absent-secret");
  const refusing = path.join(fx.dir, "no-git.sh");
  write(refusing, `#!/bin/sh\nprintf '%s\\n' 'fatal: not a git repository (or any of the parent directories): .git' 'deploying with ${secret}'\nexit 0\n`);
  const { run } = await build("git-absent-secret", {
    steps: [{ files: ["scripts/x/check.sh"] }], verification: [`\`${SCRIPT}\``], cmds: [SCRIPT],
    files: { ".gitignore": "deploy.secret\n", "deploy.secret": `${secret}\n` }, recipeOverrides: { secret_files: ["deploy.secret"] },
  });
  await landLane(run, "T-1", `${writeFile(1)} && mkdir -p scripts/x && cp '${refusing}' scripts/x/check.sh && chmod +x scripts/x/check.sh`);
  let rec = await D.merge(run);
  while (read(run.state_file).waves.at(-1).verification_retry) {
    const retried = await D.call("retry_wave_verification", { run_id: run.run_id });
    const ran = spawnSync("/bin/sh", ["-c", retried.command], { encoding: "utf8", timeout: 120000, env: process.env });
    assert.equal(ran.status, 0, ran.stderr);
    rec = await D.call("record_wave_merge", { run_id: run.run_id });
  }
  assert.equal(rec.all_checks_passed, false);
  const state = read(run.state_file);
  const merge = state.waves.at(-1).merge;
  assert.ok(merge.verification.every((c) => c.exit === 0), "every ordinary Verification row passed");
  const row = merge.activated_verification.find((c) => c.claim === claim);
  assert.equal(row.exit, 0);
  assert.equal(row.git_absent, true, JSON.stringify(row));
  const fix = state.tasks.find((t) => t.source === "verification" && t.step_text.includes(SCRIPT));
  assert.ok(fix, JSON.stringify(state.tasks.map((t) => [t.source, t.step_text])));
  assert.match(fix.step_text, /Last output:\n[^]*deploying with \[redacted\]/);
  assert.equal(fix.step_text.includes(secret), false, "no raw secret in the fix task");
  assert.equal(fs.readFileSync(run.state_file, "utf8").includes(secret), false, "no raw secret in tracker state");
});
