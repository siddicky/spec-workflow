import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  initContractEnv,
  makeRepo,
  makeWorkspace,
  installFakeDocker,
  createNewRulesBuild,
  execRules,
  runtimeFor,
  checkFor,
  drivers,
  read,
  write,
  refused,
  git,
  specText,
  contractPlanText,
  outsideRunner,
  runShellOutsideRunner,
} from "./helpers/contract-fixture.mjs";

const { root, stateDir } = initContractEnv("rt-evidence-merge-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const call = D.call;

let seq = 0;
function freshDir(label) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const iterateOutside = (run, taskId, executor) => outsideRunner(() => D.iterate(run, taskId, executor));
const mergeOutside = (run) => outsideRunner(() => D.merge(run));
const assignMergeOutside = (run) => outsideRunner(() => D.assignMerge(run));
const retryVerificationOutside = async (run) => {
  const retried = await call("retry_wave_verification", { run_id: run.run_id });
  runShellOutsideRunner(retried.command);
  return call("record_wave_merge", { run_id: run.run_id });
};

const sortedLines = (text) => [...new Set(text.split("\n").filter(Boolean))].sort();
const committedPaths = (repo, from, branch) => sortedLines(git(repo, "log", "--name-only", "--format=", `${from}..${branch}`));
const diffPaths = (repo, from, to) => sortedLines(git(repo, "diff", "--name-only", `${from}..${to}`));

const AC1_CMD = "test -f src/a.mjs && test ! -f src/break.txt";
const CLAIMS = ["AC-1", "AC-2", "P-1.1", "P-2.1"];

function assumptionsSection(registry) {
  const body = Object.entries(registry)
    .map(([id, entry]) => [`${id}:`, ...Object.entries(entry).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`)].join("\n"))
    .join("\n");
  return `\n## Assumptions\n\n\`\`\`assumptions\n${body}\n\`\`\`\n`;
}

function writeTwoStepBuild(dir, { registry = null, spec = true } = {}) {
  const planFile = path.join(dir, "build.plan.md");
  write(
    planFile,
    contractPlanText({
      steps: [
        { n: 1, files: ["src/a.mjs"] },
        { n: 2, depends: [1], files: ["src/b.mjs"] },
      ],
      acs: [
        { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: AC1_CMD },
        { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: "test -f src/b.mjs" },
      ],
      pins: ["P-1.1 [AC-1.E1] src/a.mjs exists", "P-2.1 [AC-2.E1] src/b.mjs exists"],
    }),
  );
  if (spec) {
    write(
      path.join(dir, "build.md"),
      specText([
        { ac: "AC-1", contract: { ensures: { E1: "src/a.mjs exists" } } },
        { ac: "AC-2", contract: { ensures: { E1: "src/b.mjs exists" } } },
      ]) + (registry ? assumptionsSection(registry) : ""),
    );
  }
  return planFile;
}

async function twoStepBuild(label, opts = {}) {
  const dir = freshDir(label);
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = writeTwoStepBuild(dir, opts);
  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(CLAIMS) });
  return { dir, repo, run };
}

async function landWave(ctx, task, executor, { gate = true } = {}) {
  const before = read(ctx.run.state_file);
  const from = before.integration_head ?? before.base_sha;
  await call("route_wave", { run_id: ctx.run.run_id, candidates: [{ task_id: task }] });
  const it = await iterateOutside(ctx.run, task, executor);
  await D.attest(ctx.run, it.lane.lane_id, task, "FIXED");
  const branch = read(ctx.run.state_file).lanes.find((l) => l.id === it.lane.lane_id).branch;
  const committed = committedPaths(ctx.repo, from, branch);
  const merged = await mergeOutside(ctx.run);
  if (gate) D.gateOpen(ctx.run);
  return { merged, committed };
}

test("P-4.1 each recorded merge carries exactly the paths changed since the previous recorded merge head", async () => {
  const ctx = await twoStepBuild("p41");
  const w1 = await landWave(ctx, "T-1", "mkdir -p src && echo a > src/a.mjs");
  assert.equal(w1.merged.all_checks_passed, true);
  assert.ok(w1.committed.includes("src/a.mjs"));
  assert.deepEqual(read(ctx.run.state_file).waves[0].merge.changed_paths, w1.committed);

  const w2 = await landWave(ctx, "T-2", "mkdir -p src && echo b > src/b.mjs");
  assert.equal(w2.merged.all_checks_passed, true);
  const changed = read(ctx.run.state_file).waves[1].merge.changed_paths;
  assert.deepEqual(changed, w2.committed);
  assert.ok(changed.includes("src/b.mjs"));
  assert.ok(!changed.includes("src/a.mjs"));
});

test("P-4.2 a failing assumption check is recorded as its own row, leaves the runtime merge passing and adds no task", async () => {
  const check = 'node -e "process.exit(1)"';
  const ctx = await twoStepBuild("p42", { registry: { "A-1": { claim: "the store keeps order", check } } });
  assert.deepEqual(read(ctx.run.state_file).contract.assumptions, { "A-1": { claim: "the store keeps order", check } });

  const { merged } = await landWave(ctx, "T-1", "mkdir -p src && echo a > src/a.mjs");
  assert.equal(merged.all_checks_passed, true);
  assert.deepEqual(merged.failing, []);

  const st = read(ctx.run.state_file);
  const merge = st.waves[0].merge;
  assert.equal(merge.all_checks_passed, true);
  assert.equal(merge.assumption_checks.length, 1);
  assert.equal(merge.assumption_checks[0].assumption, "A-1");
  assert.equal(merge.assumption_checks[0].cmd, check);
  assert.notEqual(merge.assumption_checks[0].exit, 0);
  assert.equal(st.tasks.filter((t) => t.source === "verification").length, 0);

  const manifest = read(st.waves[0].merge_assigned.manifest_file);
  assert.deepEqual(manifest.assumption_checks, [{ assumption: "A-1", cmd: check }]);
  const underChecks = Object.values(manifest.checks).flat();
  assert.ok(!underChecks.some((row) => row.assumption !== undefined || row.cmd === check));
  const result = read(st.waves[0].merge_assigned.result_path);
  assert.equal(result.all_checks_passed, true);
});

test("P-4.3 a malformed assumptions block refuses the build; a spec without one stores an empty registry", async () => {
  const dir = freshDir("p43");
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = writeTwoStepBuild(dir, { registry: { "A-1": { claim: "" } } });
  const err = await refused(
    call("create_impl_run", {
      plan_path: planFile,
      repo,
      path_env: process.env.PATH,
      qa_mcp_servers: { playwright: null },
      runtime: runtimeFor(CLAIMS),
    }),
  );
  assert.match(err, /assumptions block/);
  assert.match(err, /A-1: claim must be a non-empty string/);
  assert.equal(fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json")), false);

  const ctx = await twoStepBuild("p43-none");
  const contract = read(ctx.run.state_file).contract;
  assert.deepEqual(contract.assumptions, {});
  assert.equal(contract.assumptions_sha256, crypto.createHash("sha256").update("{}").digest("hex"));
});

test("P-4.4 record_wave_merge refuses a malformed or missing changed_paths and accepts none from an older assignment", async () => {
  const ctx = await twoStepBuild("p44");
  await call("route_wave", { run_id: ctx.run.run_id, candidates: [{ task_id: "T-1" }] });
  const it = await iterateOutside(ctx.run, "T-1", "mkdir -p src && echo a > src/a.mjs");
  await D.attest(ctx.run, it.lane.lane_id, "T-1", "FIXED");
  const assigned = await assignMergeOutside(ctx.run);
  const result = read(assigned.result_path);
  assert.ok(Array.isArray(result.changed_paths));

  write(assigned.result_path, { ...result, changed_paths: "src/a.mjs" });
  assert.match(await refused(call("record_wave_merge", { run_id: ctx.run.run_id })), /changed_paths must be an array of paths/);

  const { changed_paths: _omitted, ...withoutPaths } = result;
  write(assigned.result_path, withoutPaths);
  assert.match(await refused(call("record_wave_merge", { run_id: ctx.run.run_id })), /result\.json lacks changed_paths/);

  const { changed_since: _since, ...olderManifest } = read(assigned.manifest_file);
  write(assigned.manifest_file, olderManifest);
  const recorded = await call("record_wave_merge", { run_id: ctx.run.run_id });
  assert.equal(recorded.all_checks_passed, true);
  assert.equal(Object.hasOwn(read(ctx.run.state_file).waves[0].merge, "changed_paths"), false);
});

test("P-4.5 a verification retry at the same head still records the wave's own changed paths", async () => {
  const ctx = await twoStepBuild("p45");
  const w1 = await landWave(ctx, "T-1", "mkdir -p src && echo a > src/a.mjs");
  assert.equal(w1.merged.all_checks_passed, true);
  const head1 = w1.merged.head_sha;

  const w2 = await landWave(ctx, "T-2", "mkdir -p src && echo b > src/b.mjs && echo x > src/break.txt", { gate: false });
  assert.equal(w2.merged.all_checks_passed, false);
  assert.equal(read(ctx.run.state_file).waves[1].verification_retry, true);
  assert.ok(w2.committed.includes("src/b.mjs"));

  const retried = await retryVerificationOutside(ctx.run);
  const st = read(ctx.run.state_file);
  const wave2 = st.waves[1];
  assert.equal(retried.head_sha, w2.merged.head_sha);
  assert.deepEqual(wave2.merge.merged, []);
  assert.deepEqual(wave2.merge.changed_paths, w2.committed);
  assert.ok(wave2.merge.changed_paths.includes("src/b.mjs"));
  assert.ok(!wave2.merge.changed_paths.includes("src/a.mjs"));
  assert.equal(read(wave2.merge_assigned.manifest_file).changed_since, head1);
});

test("P-4.6 a workspace merge records alias-prefixed paths per repo since the previous merge heads", async () => {
  const dir = freshDir("p46");
  const claims = ["AC-1", "AC-2", "AC-3"];
  const service = { "AC-1": "web-api", "AC-2": "web-web", "AC-3": "web-api" };
  installFakeDocker(dir, {
    exec: execRules(claims),
    model: { services: { "web-api": { build: { context: "." } }, "web-web": { build: { context: "." } } } },
  });
  const { ws, repos } = makeWorkspace(dir, "ws", ["api", "web"], { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  write(
    planFile,
    contractPlanText({
      repos: ["api", "web"],
      steps: [
        { n: 1, repo: "api", files: ["src/a.mjs"] },
        { n: 2, repo: "web", files: ["src/w.mjs"] },
        { n: 3, repo: "api", depends: [1], files: ["src/b.mjs"] },
      ],
      acs: [
        { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" },
        { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: "test -f src/w.mjs" },
        { ac: "AC-3", step: 3, tag: "[static_assertion] [new]", cmd: "test -f src/b.mjs" },
      ],
    }),
  );
  const run = await createNewRulesBuild(tools, dir, {
    workspace: ws,
    plan: planFile,
    runtime: { checks: Object.fromEntries(claims.map((c) => [c, { ...checkFor(c), service: service[c] }])) },
  });

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  const it1 = await iterateOutside(run, "T-1", "mkdir -p src && echo a > src/a.mjs");
  const it2 = await iterateOutside(run, "T-2", "mkdir -p src && echo w > src/w.mjs");
  await D.attest(run, it1.lane.lane_id, "T-1", "FIXED");
  await D.attest(run, it2.lane.lane_id, "T-2", "FIXED");
  const m1 = await mergeOutside(run);
  assert.equal(m1.all_checks_passed, true);
  D.gateOpen(run);

  const st1 = read(run.state_file);
  const heads1 = st1.waves[0].merge.heads;
  const prefixed = (alias, from, to) => diffPaths(repos[alias], from, to).map((p) => `${alias}:${p}`);
  const expected1 = ["api", "web"].flatMap((a) => prefixed(a, st1.repos[a].base_sha, heads1[a])).sort();
  assert.deepEqual(st1.waves[0].merge.changed_paths, expected1);
  assert.ok(expected1.includes("api:src/a.mjs"));
  assert.ok(expected1.includes("web:src/w.mjs"));

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const it3 = await iterateOutside(run, "T-3", "mkdir -p src && echo b > src/b.mjs");
  await D.attest(run, it3.lane.lane_id, "T-3", "FIXED");
  const m2 = await mergeOutside(run);
  assert.equal(m2.all_checks_passed, true);

  const st2 = read(run.state_file);
  const heads2 = st2.waves[1].merge.heads;
  const expected2 = prefixed("api", heads1.api, heads2.api).sort();
  assert.deepEqual(st2.waves[1].merge.changed_paths, expected2);
  assert.ok(expected2.includes("api:src/b.mjs"));
  assert.ok(!st2.waves[1].merge.changed_paths.some((p) => p.startsWith("web:")));
});
