// The container half of the integration gate (AC-2): a build whose typecheck is red on the base is credited at its first
// wave merge by delta against the container baseline its preflight captured (copied into the run at creation), a new
// host failure is caught on the host before any container check, a new container failure blocks the merge naming the
// claim, a command that passes on the base keeps its absolute receipt, and a workspace keeps one baseline per repo.
// In-process, with the fake docker in the container and a fake `npm` on the host.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, read, git, makeRepo, makeWorkspace, checkFor, installFakeDocker, receiptsOf, createNewRulesBuild, passingPreflight, drivers } from "./helpers/realign.mjs";
import { readPassRecord } from "../server/environment.mjs";
import { commandClaim } from "../server/orbstack.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-container-delta-merge-");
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
const { call } = drivers(tools);
const dock = installFakeDocker(root, {});

const TYPECHECK = "npm run typecheck";
const SCRIPT = "bash scripts/x/check.sh";
const TS2590 = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.";
const TS2322 = "src/b.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.";
const RED_TSC = `${TS2590}\nFound 1 error.\n`;
const RED_PLUS_TS2322 = `${TS2590}\n${TS2322}\nFound 1 error.\n`;
const S0 = ["Found <n> error.", "compiler:src/a.ts:TS2590:Expression produces a union type that is too complex to represent."];
const NEW_TS2322 = ["compiler:src/b.ts:TS2322:Type 'string' is not assignable to type 'number'."];
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const canonical = (value) => Array.isArray(value) ? `[${value.map(canonical).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`
  : JSON.stringify(value);

// A fake `npm` first on PATH: its first run prints `base` (the merge's baseline, on the base), every later run prints
// `merged`; each run is logged. Both outputs exit with `exit`.
function fakeNpm(name, { base, merged = base, exit = 2 }) {
  const dir = path.join(root, `npm-${name}`);
  write(path.join(dir, "base.out"), base);
  write(path.join(dir, "merged.out"), merged);
  const bin = path.join(dir, "npm");
  write(bin, `#!/bin/sh\necho "$*" >> "${dir}/calls.log"\nif [ "$(wc -l < "${dir}/calls.log")" -le 1 ]; then cat "${dir}/base.out"; else cat "${dir}/merged.out"; fi\nexit ${exit}\n`);
  fs.chmodSync(bin, 0o755);
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
  return { runs: () => (fs.existsSync(path.join(dir, "calls.log")) ? fs.readFileSync(path.join(dir, "calls.log"), "utf8").split("\n").filter(Boolean).length : 0) };
}

// The incident's plan (P-1.1): one step that creates scripts/x/check.sh, a red-on-base typecheck, and the script.
function incidentPlan(name, verification = [TYPECHECK, SCRIPT]) {
  const text = `# incident fixture\n> Status: APPROVED by user on 2026-12-04\n\n## Steps\n\n### Step 1. Add the check script\nDepends on: none\nFiles: \`src/f1.txt\`, \`scripts/x/check.sh\`\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n\n## Verification\n\n${verification.map((c) => `- \`${c}\``).join("\n")}\n`;
  const file = path.join(root, `${name}.plan.md`);
  write(file, text);
  return file;
}
const execRule = (claim, rule, service = "web") => ({ when: `${service} echo ${claim}: ok`, ...rule });
const okRule = (claim, service = "web") => execRule(claim, { stdout: `${claim}: ok\n` }, service);

// Preflight with the typecheck probe answering `probe`, then create the build; the container answers nothing until a test
// sets its rules for the merge.
async function incidentBuild(name, { probe = { exit: 2, output: RED_TSC }, verification } = {}) {
  const repo = makeRepo(root, name, { stateDir });
  const plan = incidentPlan(name, verification);
  const claims = ["AC-1", ...(verification ?? [TYPECHECK, SCRIPT]).map(commandClaim)];
  const build = await createNewRulesBuild(tools, root, {
    repo, plan, runtime: { checks: Object.fromEntries(claims.map((c) => [c, checkFor(c)])) },
    params: { preflight_verification: true }, probes: { [commandClaim(TYPECHECK)]: probe },
  });
  return { repo, build };
}
// Wave 1 lands nothing (its one task is resolved on the base): the merge runs the baseline and Verification on the base.
async function assignFirstMerge(build) {
  await call("resolve_task", { run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "existing behavior" });
  await call("route_wave", { run_id: build.run_id, candidates: [] });
  const assigned = await call("assign_wave_merge", { run_id: build.run_id });
  const { spawnSync } = await import("node:child_process");
  const ran = spawnSync("/bin/sh", ["-c", assigned.command], { encoding: "utf8", timeout: 120000, env: process.env });
  assert.equal(ran.status, 0, ran.stderr);
  return assigned;
}
const receiptOf = (build, claim) => receiptsOf(stateDir, build.run_id).filter((r) => r.claim === claim).sort((a, b) => a.finished_at.localeCompare(b.finished_at)).at(-1);
const containerChecks = (before, claim) => dock.calls().slice(before).filter((c) => c.sub === "exec" && c.argv.join(" ").includes(claim));
const p12Digest = (repo, environment) => {
  const fields = { claim: commandClaim(TYPECHECK), base_commit: git(repo, "rev-parse", "HEAD"), sigs: S0, capped: false, truncated: false, environment, comparator: 1 };
  return sha256(canonical(fields));
};
const approvedHash = (repo) => sha256(fs.readFileSync(path.join(repo, ".spec-ralph", "environment.json")));

test("P-2.1 the first wave merge credits the red-on-base typecheck in the container by delta against the preflight's baseline", async () => {
  fakeNpm("p21", { base: RED_TSC });
  const { repo, build } = await incidentBuild("p21");
  const claim = commandClaim(TYPECHECK);
  const stored = read(build.state_file).verification_baseline_container;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].digest, p12Digest(repo, approvedHash(repo)));
  dock.setControl({ exec: [execRule(claim, { status: 2, stdout: RED_TSC }), okRule("AC-1")] });
  await assignFirstMerge(build);
  const recorded = await call("record_wave_merge", { run_id: build.run_id });
  assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded));
  const receipt = receiptOf(build, claim);
  assert.equal(receipt.outcome, "verified");
  assert.equal(receipt.reason, "pre-existing failures only");
  assert.equal(receipt.strategy, "baseline-delta");
  assert.equal(receipt.observation_class, "recognized-failure");
  assert.deepEqual(receipt.failure_signatures, S0);
  assert.deepEqual(receipt.new_signatures, []);
  assert.equal(receipt.comparator_version, 1);
  assert.equal(receipt.baseline_digest, p12Digest(repo, approvedHash(repo)));
  dock.setControl({});
});

test("P-2.2 a new host failure fails the Verification row with only its signature and runs no container check", async () => {
  fakeNpm("p22", { base: RED_TSC, merged: RED_PLUS_TS2322 });
  const { build } = await incidentBuild("p22");
  const claim = commandClaim(TYPECHECK);
  dock.setControl({ exec: [execRule(claim, { status: 2, stdout: RED_TSC }), okRule("AC-1")] });
  await assignFirstMerge(build);
  const before = dock.calls().length;
  const recorded = await call("record_wave_merge", { run_id: build.run_id });
  assert.equal(recorded.all_checks_passed, false);
  const row = read(build.state_file).waves.at(-1).merge.verification.find((c) => c.cmd === TYPECHECK);
  assert.notEqual(row.exit, 0);
  assert.deepEqual(row.new_sigs, NEW_TS2322);
  assert.ok(recorded.failing.some((f) => f.cmd === TYPECHECK && f.kind === "verification"), JSON.stringify(recorded.failing));
  assert.equal(dock.calls().slice(before).filter((c) => c.sub === "exec").length, 0, "no container check ran for this merge");
  dock.setControl({});
});

test("P-2.3 a new container failure blocks the receipt with the new signature and refuses the merge without rerunning it on the host", async () => {
  const npm = fakeNpm("p23", { base: RED_TSC });
  const { build } = await incidentBuild("p23");
  const claim = commandClaim(TYPECHECK);
  dock.setControl({ exec: [execRule(claim, { status: 2, stdout: RED_PLUS_TS2322 }), okRule("AC-1")] });
  await assignFirstMerge(build);
  const hostRuns = npm.runs();
  const before = dock.calls().length;
  await assert.rejects(call("record_wave_merge", { run_id: build.run_id }), (err) => err.message.includes(claim));
  assert.equal(containerChecks(before, claim).length, 1, "the container check ran once");
  const receipt = receiptOf(build, claim);
  assert.equal(receipt.outcome, "blocked");
  assert.equal(receipt.reason, "new failures: 1");
  assert.deepEqual(receipt.new_signatures, NEW_TS2322);
  assert.equal(read(build.state_file).waves.at(-1).merge ?? null, null, "no wave merge is recorded");
  assert.equal(npm.runs(), hostRuns, "nothing ran on the host after the container check failed");
  dock.setControl({});
});

test("P-2.4 a Verification command that passes on the base keeps its verified receipt with no baseline digest", async () => {
  fakeNpm("p24", { base: "typecheck ok\n", exit: 0 });
  const claim = commandClaim(TYPECHECK);
  const { build } = await incidentBuild("p24", { probe: { exit: 0, output: `${claim}: ok\n` } });
  assert.deepEqual(read(build.state_file).verification_baseline_container, []);
  dock.setControl({ exec: [okRule(claim), okRule("AC-1")] });
  await assignFirstMerge(build);
  const recorded = await call("record_wave_merge", { run_id: build.run_id });
  assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded));
  const receipt = receiptOf(build, claim);
  assert.equal(receipt.outcome, "verified");
  assert.equal(receipt.strategy, "baseline-delta");
  assert.equal(receipt.observation_class, "passed");
  assert.equal(Object.hasOwn(receipt, "baseline_digest"), false);
  dock.setControl({});
});

test("P-2.5 in a two-repo workspace each repo's red-on-base typecheck has its own baseline record on its own base commit and its own verified receipt", async () => {
  fakeNpm("p25", { base: RED_TSC });
  const { ws, repos } = makeWorkspace(root, "p25", ["api", "web"], { stateDir });
  const commands = { api: `[api] ${TYPECHECK}`, web: `[web] ${TYPECHECK}` };
  const text = `# workspace fixture\n> Status: APPROVED by user on 2026-12-04\n\n## Repos\n\n- \`api\` — the api repo\n- \`web\` — the web repo\n\n## Steps\n\n1. **Keep the readme.** Files: \`README.md\`.\n   Depends on: none\n   Repo: api\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n\n## Verification\n\n- ${commands.api.replace(TYPECHECK, `\`${TYPECHECK}\``)}\n- ${commands.web.replace(TYPECHECK, `\`${TYPECHECK}\``)}\n`;
  const plan = path.join(root, "p25.plan.md");
  write(plan, text);
  const parsedClaims = Object.fromEntries(Object.entries(commands).map(([alias]) => [alias, commandClaim(`SR_REPO=${alias} ${TYPECHECK}`)]));
  const checkIn = (claim, alias) => ({ ...checkFor(claim), service: `web-${alias}` });
  const runtime = { checks: { "AC-1": checkIn("AC-1", "api"), ...Object.fromEntries(Object.entries(parsedClaims).map(([alias, claim]) => [claim, checkIn(claim, alias)])) } };
  // the repos' bases differ, so a record filed under the wrong repo's commit cannot match
  write(path.join(repos.web, "web.txt"), "web only\n");
  git(repos.web, "add", ".");
  git(repos.web, "commit", "-qm", "web base");
  const create = { plan_path: plan, workspace: ws, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime, preflight_verification: true };
  await passingPreflight(tools, root, create, { probes: Object.fromEntries(Object.values(parsedClaims).map((claim) => [claim, { exit: 2, output: RED_TSC }])) });
  // the workspace preflight's repo-to-commit map, as each repo's pass record holds it (creation supersedes the records)
  const preflightBase = Object.fromEntries(Object.entries(repos).map(([alias, repo]) => [alias, readPassRecord(stateDir, repo).base_commit]));
  assert.notEqual(preflightBase.api, preflightBase.web);
  const build = await tools.create_impl_run.run(create);
  const state = read(build.state_file);
  for (const [alias, claim] of Object.entries(parsedClaims)) {
    const records = state.verification_baseline_container.filter((r) => r.claim === claim);
    assert.equal(records.length, 1, `one baseline record for ${alias}`);
    assert.equal(records[0].base_commit, preflightBase[alias]);
    assert.deepEqual(records[0].sigs, S0);
  }
  dock.setControl({ model: { services: { "web-api": { build: { context: "." } }, "web-web": { build: { context: "." } } } }, exec: [
    ...Object.entries(parsedClaims).map(([alias, claim]) => execRule(claim, { status: 2, stdout: RED_TSC }, `web-${alias}`)),
    okRule("AC-1", "web-api"),
  ] });
  await assignFirstMerge(build);
  const recorded = await call("record_wave_merge", { run_id: build.run_id });
  assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded));
  for (const [alias, claim] of Object.entries(parsedClaims)) {
    const receipt = receiptOf(build, claim);
    assert.equal(receipt.outcome, "verified", `${alias}: ${receipt.reason}`);
    assert.equal(receipt.reason, "pre-existing failures only");
    assert.equal(receipt.baseline_digest, state.verification_baseline_container.find((r) => r.claim === claim).digest);
  }
  dock.setControl({});
});
