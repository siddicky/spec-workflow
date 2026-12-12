// Tests for Encore/PHP runtime proof file-level memoization, runner batching + solo fallback,
// per-service concurrency, deployment snapshot caching, and async record_wave_merge job/poll.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { deploymentStore } from "../server/orbstack.mjs";
import {
  CLAIM_PROBE_PREFIX,
  JSON_BEGIN,
  JSON_END,
  KNOWN_PLAYWRIGHT_CLAIM_SHA256,
  PW_JSON_BEGIN,
  PW_JSON_END,
  PW_PREBUILD_FAILED,
  buildPlaywrightRunnerArgv,
  buildVitestRunnerArgv,
  extractPlaywrightJson,
  parseClaimProbeOutput,
  parseDecomposableCheck,
  synthesizeCheckArgv,
  verifyPlaywrightFileReport,
  verifyPlaywrightPinReport,
  verifyVitestJsonReport,
} from "../server/runtime-proof-batch.mjs";
import { registerImplTools } from "../server/impl.mjs";
import { installFakeDocker, makeRepo, tmpRoot } from "./helpers/realign.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const vitestReport = (entries) => `${JSON_BEGIN}\n${JSON.stringify({
  numTotalTests: entries.reduce((n, e) => n + e.assertions.length, 0),
  numPassedTests: entries.reduce((n, e) => n + e.assertions.filter((a) => a.status === "passed").length, 0),
  numFailedTests: entries.reduce((n, e) => n + e.assertions.filter((a) => a.status === "failed").length, 0),
  testResults: entries.map((e) => ({
    name: e.name,
    status: e.status ?? "passed",
    startTime: 1000,
    endTime: 1000 + (e.ms ?? 25),
    assertionResults: e.assertions,
  })),
})}\n${JSON_END}\n`;

test("parseDecomposableCheck recognizes Encore/Vitest, Console, PHP chains and structured checks, and rejects unsafe or custom shell", () => {
  const encoreCmd = "cd /app;t(){ rm -f /tmp/r.json;CI=true encore test $1 --reporter=json --outputFile=/tmp/r.json>/tmp/l 2>&1;node -e 'r=require(process.argv[1]);process.exit(r.numTotalTests>0&&r.numTotalTests==r.numPassedTests?0:1)' /tmp/r.json;};c(){ rm -f /tmp/c.json;npm --prefix console/app test -- $1 --reporter=json --outputFile=/tmp/c.json>/tmp/l 2>&1;node -e 'r=require(process.argv[1]);process.exit(r.numTotalTests>0&&r.numTotalTests==r.numPassedTests?0:1)' /tmp/c.json;};bash scripts/osa-console-strict.selftest.sh >/tmp/s.log 2>&1&&t compliance/osa-takedown.test.ts&&t legacy/osa-takedown.test.ts&&c src/components/reports-osa.test.tsx&&echo P-8.7 passed";
  const parsedEncore = parseDecomposableCheck({
    service: "ms-backend",
    argv: ["sh", "-c", encoreCmd],
    expected: "P-8.7 passed",
  });
  assert.deepEqual(parsedEncore, {
    source: "parsed",
    steps: [
      { kind: "bash-script", cwd: "/app", file: "scripts/osa-console-strict.selftest.sh" },
      { kind: "encore-vitest", cwd: "/app", file: "compliance/osa-takedown.test.ts" },
      { kind: "encore-vitest", cwd: "/app", file: "legacy/osa-takedown.test.ts" },
      { kind: "vitest", cwd: "/app", prefix: "console/app", file: "src/components/reports-osa.test.tsx" },
    ],
  });

  const phpCmd = "cd /repo && php scripts/osa_takedown/test_offsale.php >/tmp/p.log 2>&1 && grep -Eq '^[1-9][0-9]* assertions, 0 failures$' /tmp/p.log && php scripts/osa_takedown/test_mover.php >/tmp/p.log 2>&1 && grep -Eq '^[1-9][0-9]* assertions, 0 failures$' /tmp/p.log && echo 'AC-9 passed'";
  const parsedPhp = parseDecomposableCheck({
    service: "legacy-php",
    argv: ["sh", "-c", phpCmd],
    expected: "AC-9 passed",
  });
  assert.deepEqual(parsedPhp, {
    source: "parsed",
    steps: [
      { kind: "php-assert", cwd: "/repo", file: "scripts/osa_takedown/test_offsale.php" },
      { kind: "php-assert", cwd: "/repo", file: "scripts/osa_takedown/test_mover.php" },
    ],
  });

  const structured = parseDecomposableCheck({
    service: "ms-backend",
    runner: "encore-vitest",
    cwd: "/app",
    files: ["legacy/a.test.ts", "compliance/b.test.ts"],
    expected: "AC-1 passed",
  });
  assert.equal(structured?.source, "structured");
  assert.equal(structured?.steps.length, 2);

  // Strict rejections: custom shell, mismatched echo, traversal, baseline-delta, artifact_path, contradicted verdict
  assert.equal(parseDecomposableCheck({
    service: "legacy-php",
    argv: ["sh", "-c", "cd /repo && n=$(grep -c foo bar.php); echo 'ok'"],
    expected: "ok",
  }), null);
  assert.equal(parseDecomposableCheck({
    service: "legacy-php",
    argv: ["sh", "-c", phpCmd],
    expected: "DIFFERENT",
  }), null);
  assert.equal(parseDecomposableCheck({
    service: "ms-backend",
    runner: "encore-vitest",
    files: ["../escape.test.ts"],
    expected: "ok",
  }), null);
  assert.equal(parseDecomposableCheck({
    service: "ms-backend",
    runner: "encore-vitest",
    files: ["legacy/a.test.ts"],
    expected: "ok",
    strategy: "baseline-delta",
  }), null);
  assert.equal(parseDecomposableCheck({
    service: "ms-backend",
    runner: "encore-vitest",
    files: ["legacy/a.test.ts"],
    expected: "ok",
    artifact_path: "/app/out.bin",
  }), null);
  assert.equal(parseDecomposableCheck({
    service: "ms-backend",
    runner: "encore-vitest",
    files: ["legacy/a.test.ts"],
    expected: "ok",
    verdict: "contradicted",
  }), null);
});

test("verifyVitestJsonReport enforces non-empty per-file pass, rejects 0-test or missing files, and fails if any unexpected extra file ran", () => {
  const report = {
    testResults: [
      { name: "/app/legacy/a.test.ts", status: "passed", startTime: 100, endTime: 145, assertionResults: [{ status: "passed" }] },
      { name: "/app/legacy/empty.test.ts", status: "passed", startTime: 200, endTime: 205, assertionResults: [] },
      { name: "/app/legacy/bad.test.ts", status: "failed", startTime: 300, endTime: 320, assertionResults: [{ status: "failed" }] },
    ],
  };
  const v = verifyVitestJsonReport(report, "/app", [
    "legacy/a.test.ts",
    "legacy/empty.test.ts",
    "legacy/bad.test.ts",
    "legacy/missing.test.ts",
  ]);
  assert.deepEqual(v.passed.get("legacy/a.test.ts"), { passedCount: 1, totalCount: 1, durationMs: 45 });
  assert.equal(v.passed.has("legacy/empty.test.ts"), false);
  assert.match(v.failed.get("legacy/empty.test.ts"), /0 tests/);
  assert.match(v.failed.get("legacy/bad.test.ts"), /1 of 1 test\(s\) failed/);
  assert.deepEqual(v.missing, ["legacy/missing.test.ts"]);
  assert.deepEqual(v.unexpected, []);

  // Any unrequested file in testResults fails the whole batch even if all requested files passed
  const extraReport = {
    testResults: [
      { name: "/app/legacy/a.test.ts", status: "passed", startTime: 100, endTime: 120, assertionResults: [{ status: "passed" }] },
      { name: "/app/compliance/restriction-holds.test.ts", status: "passed", startTime: 120, endTime: 150, assertionResults: [{ status: "passed" }] },
    ],
  };
  const vx = verifyVitestJsonReport(extraReport, "/app", ["legacy/a.test.ts"]);
  assert.equal(vx.passed.size, 0, "no file credited when an unexpected file ran");
  assert.deepEqual(vx.unexpected, ["/app/compliance/restriction-holds.test.ts"]);
  assert.match(vx.failed.get("legacy/a.test.ts"), /unexpected test file\(s\) ran outside requested set.*restriction-holds/);
});

test("encore-vitest argv passes positional file filters without `--` so Vitest never runs the full suite", () => {
  const synth = synthesizeCheckArgv({
    runner: "encore-vitest",
    cwd: "/app",
    files: ["legacy/a.test.ts", "compliance/b.test.ts"],
    expected: "AC-1 passed",
  });
  assert.ok(synth[2].includes("CI=true encore test 'legacy/a.test.ts' 'compliance/b.test.ts'"));
  assert.equal(synth[2].includes("encore test -- "), false, "must never pass `--` to encore test");

  const batchArgv = buildVitestRunnerArgv({
    kind: "encore-vitest",
    cwd: "/app",
    files: ["legacy/a.test.ts", "compliance/b.test.ts"],
    batched: true,
  });
  assert.ok(batchArgv[2].includes("CI=true encore test 'legacy/a.test.ts' 'compliance/b.test.ts' --reporter=json"));
  assert.equal(batchArgv[2].includes("encore test -- "), false, "batched encore test must omit `--`");
});

test("file-level proof batch runs distinct Encore files once in one batched invocation and caches deployment snapshots", async (t) => {
  const root = tmpRoot("rt-file-batch-");
  const pathBefore = process.env.PATH;
  t.after(() => {
    process.env.PATH = pathBefore;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const state = path.join(root, "state");
  const dock = installFakeDocker(root, {
    exec: [{
      when: "encore test 'legacy/a.test.ts' 'legacy/b.test.ts' 'compliance/c.test.ts'",
      stdout: vitestReport([
        { name: "/app/legacy/a.test.ts", ms: 40, assertions: [{ status: "passed" }, { status: "passed" }] },
        { name: "/app/legacy/b.test.ts", ms: 30, assertions: [{ status: "passed" }] },
        { name: "/app/compliance/c.test.ts", ms: 55, assertions: [{ status: "passed" }] },
      ]),
    }],
  });
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const run = "i-11111111-2222-4333-8444-555555555555";
  const dep = await store.start(run, { key: "merge:1", repos: [{ dir: repo }] });
  try {
    const batch = new Map();
    const mk = (claim, files) => ({
      deployment_id: dep.deployment_id,
      service: "web",
      claim,
      runner: "encore-vitest",
      cwd: "/app",
      files,
      expected: `${claim} passed`,
      observation: `${claim} files pass`,
      lifecycle: true,
    });
    const defs = [
      mk("P-1.1", ["legacy/a.test.ts", "legacy/b.test.ts"]),
      mk("P-1.2", ["legacy/a.test.ts", "compliance/c.test.ts"]),
      mk("P-1.3", ["legacy/b.test.ts", "compliance/c.test.ts"]),
      mk("P-1.4", ["legacy/a.test.ts"]),
    ];
    const stats = await store.prewarmFileBatch(run, {
      deployment_id: dep.deployment_id,
      service: "web",
      checks: defs,
      timeout_sec: 120,
    }, batch);
    assert.equal(stats.executed, 1, "all 3 distinct Encore files ran in 1 batched runner process");
    assert.equal(stats.batched, 1);
    assert.equal(stats.solo, 0);

    const receipts = [];
    for (const def of defs) receipts.push(await store.check(run, def, 600, batch));
    assert.equal(receipts.every((r) => r.outcome === "verified"), true);
    assert.equal(dock.calls().filter(({ sub }) => sub === "exec").length, 1, "only 1 container exec across 4 claims (7 file refs)");
    // Deployment snapshot cached: only 1 docker inspect for the single healthy container across all 4 claims
    assert.equal(dock.calls().filter(({ sub }) => sub === "inspect").length, 1);

    // Ownership and reuse provenance: P-1.1 owns a & b; P-1.2 reuses a from P-1.1 and owns c; P-1.3 & P-1.4 reuse everything
    assert.equal(Object.hasOwn(receipts[0], "reused_from"), false);
    assert.equal(receipts[1].reused_files["legacy/a.test.ts"], receipts[0].evidence_id);
    assert.equal(receipts[2].reused_from, receipts[0].evidence_id);
    assert.equal(receipts[2].reused_files["legacy/b.test.ts"], receipts[0].evidence_id);
    assert.equal(receipts[2].reused_files["compliance/c.test.ts"], receipts[1].evidence_id);
    assert.equal(receipts[3].reused_from, receipts[0].evidence_id);
    assert.equal(receipts[0].file_proofs[0].batched, true);
    assert.equal(receipts[0].file_proofs[0].passed_tests, 2);
  } finally {
    await store.stop(run, dep.deployment_id);
  }
});

test("batched Encore run falls back to solo when multi-file args match no files, and keeps 0-test files red", async (t) => {
  const root = tmpRoot("rt-file-fallback-");
  const pathBefore = process.env.PATH;
  t.after(() => {
    process.env.PATH = pathBefore;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const state = path.join(root, "state");
  const dock = installFakeDocker(root, {
    exec: [
      {
        // Simulate multi-file `encore test a b` matching no files
        when: "encore test 'legacy/good.test.ts' 'legacy/zero.test.ts'",
        stdout: vitestReport([]),
        exit: 1,
      },
      {
        when: "encore test 'legacy/good.test.ts'",
        stdout: vitestReport([{ name: "/app/legacy/good.test.ts", assertions: [{ status: "passed" }] }]),
      },
      {
        when: "encore test 'legacy/zero.test.ts'",
        stdout: vitestReport([{ name: "/app/legacy/zero.test.ts", assertions: [] }]),
      },
    ],
  });
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const run = "i-22222222-2222-4333-8444-555555555555";
  const dep = await store.start(run, { key: "merge:1", repos: [{ dir: repo }] });
  try {
    const batch = new Map();
    const defs = [
      { deployment_id: dep.deployment_id, service: "web", claim: "P-2.1", runner: "encore-vitest", cwd: "/app", files: ["legacy/good.test.ts"], expected: "P-2.1 passed", observation: "good passes", lifecycle: true },
      { deployment_id: dep.deployment_id, service: "web", claim: "P-2.2", runner: "encore-vitest", cwd: "/app", files: ["legacy/zero.test.ts"], expected: "P-2.2 passed", observation: "zero stays red", lifecycle: true },
      { deployment_id: dep.deployment_id, service: "web", claim: "P-2.3", runner: "encore-vitest", cwd: "/app", files: ["legacy/good.test.ts"], expected: "P-2.3 passed", observation: "good reused", lifecycle: true },
    ];
    const stats = await store.prewarmFileBatch(run, { deployment_id: dep.deployment_id, service: "web", checks: defs }, batch);
    assert.equal(stats.batched, 1);
    assert.equal(stats.solo, 2, "both files fell back to solo execution");

    const r1 = await store.check(run, defs[0], 600, batch);
    const r2 = await store.check(run, defs[1], 600, batch);
    const r3 = await store.check(run, defs[2], 600, batch);
    assert.equal(r1.outcome, "verified");
    assert.equal(r2.outcome, "blocked", "0-test file stays red");
    assert.match(r2.reason, /0 tests/);
    assert.equal(r3.outcome, "verified");
    assert.equal(r3.reused_from, r1.evidence_id);
    assert.equal(dock.calls().filter(({ sub }) => sub === "exec").length, 3, "1 failed batch + 2 solo, reused by P-2.3");
  } finally {
    await store.stop(run, dep.deployment_id);
  }
});

test("batched Encore run fails fast and blocks claims without solo retries if an unrequested file runs", async (t) => {
  const root = tmpRoot("rt-file-unexpected-");
  const pathBefore = process.env.PATH;
  t.after(() => {
    process.env.PATH = pathBefore;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const state = path.join(root, "state");
  const dock = installFakeDocker(root, {
    exec: [{
      when: "encore test 'legacy/a.test.ts' 'legacy/b.test.ts'",
      stdout: vitestReport([
        { name: "/app/legacy/a.test.ts", assertions: [{ status: "passed" }] },
        { name: "/app/legacy/b.test.ts", assertions: [{ status: "passed" }] },
        { name: "/app/compliance/restriction-holds.test.ts", assertions: [{ status: "passed" }] },
      ]),
    }],
  });
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const run = "i-44444444-2222-4333-8444-555555555555";
  const dep = await store.start(run, { key: "merge:1", repos: [{ dir: repo }] });
  try {
    const batch = new Map();
    const defs = [
      { deployment_id: dep.deployment_id, service: "web", claim: "P-3.1", runner: "encore-vitest", cwd: "/app", files: ["legacy/a.test.ts"], expected: "P-3.1 passed", observation: "a", lifecycle: true },
      { deployment_id: dep.deployment_id, service: "web", claim: "P-3.2", runner: "encore-vitest", cwd: "/app", files: ["legacy/b.test.ts"], expected: "P-3.2 passed", observation: "b", lifecycle: true },
    ];
    const stats = await store.prewarmFileBatch(run, { deployment_id: dep.deployment_id, service: "web", checks: defs }, batch);
    assert.equal(stats.batched, 1);
    assert.equal(stats.solo, 0, "must not fall back to N solo runs when runner ignores file filters");

    const r1 = await store.check(run, defs[0], 600, batch);
    const r2 = await store.check(run, defs[1], 600, batch);
    assert.equal(r1.outcome, "blocked");
    assert.equal(r2.outcome, "blocked");
    assert.match(r1.reason, /unexpected test file\(s\) ran outside requested set.*restriction-holds/);
    assert.equal(dock.calls().filter(({ sub }) => sub === "exec").length, 1);
  } finally {
    await store.stop(run, dep.deployment_id);
  }
});

test("autoRuntimeClaims runs independent services concurrently and record_wave_merge supports async job/poll without duplicate deployments", async (t) => {
  const root = tmpRoot("rt-async-merge-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runId = "i-33333333-2222-4333-8444-555555555555";
  const repoDir = makeRepo(root, "repo", { stateDir: path.join(root, "state") });
  const outDir = path.join(repoDir, ".spec-ralph", "runs", "33333333");
  const mergeWt = path.join(repoDir, ".spec-ralph", "worktrees", "_merge");
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(mergeWt, { recursive: true });
  const manifestPath = path.join(outDir, "manifest.json");
  const resultPath = path.join(outDir, "result.json");
  fs.writeFileSync(manifestPath, JSON.stringify({ checks: {} }));
  const { execFileSync } = await import("node:child_process");
  const headSha = execFileSync("git", ["-C", repoDir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  execFileSync("git", ["-C", repoDir, "worktree", "add", "--detach", mergeWt, headSha], { stdio: "ignore" });
  fs.writeFileSync(resultPath, JSON.stringify({
    wave: 1,
    head_sha: headSha,
    base_sha: headSha,
    merged: [],
    already: [],
    conflicts: [],
    errors: [],
    verification: [],
    merge_checks: [],
    local_checks: [],
    activated_verification: [],
  }));

  const state = {
    run_id: runId,
    mode: "implement",
    status: "open",
    repo: repoDir,
    base_sha: headSha,
    integration_branch: "spec-ralph/test/integration",
    integration_head: headSha,
    output_dir: outDir,
    wave: 1,
    wave_cap: 3,
    acs: [
      { ac: "AC-1", text: "backend", check: null },
      { ac: "AC-2", text: "php", check: null },
    ],
    verification: [],
    tasks: [],
    lanes: [],
    events: [],
    waves: [{
      n: 1,
      base_sha: headSha,
      task_ids: [],
      lanes: [],
      merge: null,
      gate: null,
      merge_assigned: {
        attempt_id: "att-1",
        out_dir: outDir,
        manifest_file: manifestPath,
        result_path: resultPath,
        repro_rows: [],
        deferred_merge_checks: [],
        deferred_verification: [],
        seq: 0,
      },
    }],
    runtime: {
      checks: {
        "AC-1": { service: "ms-backend", argv: ["sh", "-c", "echo AC-1 passed"], expected: "AC-1 passed", observation: "backend" },
        "AC-2": { service: "legacy-php", argv: ["sh", "-c", "echo AC-2 passed"], expected: "AC-2 passed", observation: "php" },
      },
    },
  };

  let starts = 0;
  let stops = 0;
  const activeServices = new Set();
  let maxConcurrentServices = 0;
  const savedReceipts = [];
  let activeTargetKey = null;
  const sourceSig = { heads: { ".": headSha }, digest: "d1" };

  const mockStore = {
    async start(_run, target) {
      starts++;
      activeTargetKey = target.key;
      return { deployment_id: "dep-1", status: "ready", target: target.key, source: sourceSig };
    },
    async stop() { stops++; },
    receipts(_run, target) {
      return savedReceipts.filter((r) => !target || r.target === target.key);
    },
    async check(_run, params) {
      activeServices.add(params.service);
      maxConcurrentServices = Math.max(maxConcurrentServices, activeServices.size);
      await sleep(180);
      activeServices.delete(params.service);
      const rec = {
        evidence_id: `E-${params.claim}`,
        claim: params.claim,
        service: params.service,
        outcome: "verified",
        target: activeTargetKey,
        source: sourceSig,
        finished_at: new Date().toISOString(),
      };
      savedReceipts.push(rec);
      return rec;
    },
  };

  class ToolError extends Error {}
  const tools = {};
  const H = {
    ToolError,
    loadRun: () => state,
    saveRun: () => {},
    requireOpen: () => {},
    nowIso: () => new Date().toISOString(),
    pushEvent: (s, msg) => s.events.push(msg),
    shq: (s) => `'${s}'`,
    git: () => headSha,
    runtimeStore: mockStore,
  };
  registerImplTools(tools, H);

  // First call with async: true returns immediately while runtime verification runs in background
  const first = await tools.record_wave_merge.run({ run_id: runId, async: true });
  assert.equal(first.status, "running");
  assert.equal(first.pending, true);
  assert.ok(first.job_id);

  // impl_status surfaces the in-flight merge recording job
  const st = tools.impl_status.run({ run_id: runId });
  assert.equal(st.merge_recording?.status, "running");
  assert.equal(st.merge_recording?.job_id, first.job_id);

  // Second call while still running attaches to the SAME job (still only 1 deployment start)
  const second = await tools.record_wave_merge.run({ run_id: runId, wait_sec: 0 });
  assert.equal(second.pending, true);
  assert.equal(second.job_id, first.job_id);

  // Third call waits for completion and receives the final recorded merge result
  const done = await tools.record_wave_merge.run({ run_id: runId, wait_sec: 10 });
  assert.equal(done.pending, undefined);
  assert.equal(done.wave, 1);
  assert.equal(done.all_checks_passed, true);
  assert.equal(starts, 1, "polling never starts a duplicate deployment");
  assert.equal(stops, 1, "deployment stopped cleanly once");
  assert.equal(maxConcurrentServices, 2, "ms-backend and legacy-php ran concurrently");
});

const KNOWN_CLAIM_HASH = [...KNOWN_PLAYWRIGHT_CLAIM_SHA256][0];
const pwReport = ({ rootDir = "/app/web/e2e", errors = [], specs = [] }) =>
  `${PW_JSON_BEGIN}\n${JSON.stringify({ config: rootDir === null ? null : { rootDir }, errors, specs })}\n${PW_JSON_END}\n`;
const pwPassTest = (duration = 120, projectName = "chromium") => ({
  projectId: projectName,
  projectName,
  status: "expected",
  expectedStatus: "passed",
  results: [{ status: "passed", duration }],
});

test("parseDecomposableCheck recognizes narrow v1 Playwright claim e2e and claim cmd chains and rejects non-matching shapes", () => {
  assert.deepEqual(parseDecomposableCheck({
    service: "cams-app",
    argv: ["claim", "e2e", "P-1.1"],
    expected: "P-1.1: pass",
  }), {
    source: "parsed",
    steps: [{ kind: "playwright-claim-pin", cwd: "/app/web", pin: "P-1.1" }],
  });

  const t2Cmd = "cd web&&o=$(npx playwright test e2e/mock-exam.spec.ts --reporter=line 2>&1);echo \"$o\"|tail -4;echo \"$o\"|grep -qE '[1-9][0-9]* passed'&&! echo \"$o\"|grep -qE '[0-9]+ (skipped|failed|flaky|did not run)'";
  assert.deepEqual(parseDecomposableCheck({
    service: "cams-app",
    argv: ["claim", "cmd", "T-2", t2Cmd],
    expected: "T-2: pass",
  }), {
    source: "parsed",
    steps: [{ kind: "playwright-claim-file", cwd: "/app/web", file: "e2e/mock-exam.spec.ts" }],
  });

  const t3Cmd = "cd web&&o=$(npx playwright test e2e/mock-flow.spec.ts --reporter=line 2>&1);echo \"$o\"|tail -4;echo \"$o\"|grep -qE '[1-9][0-9]* passed'&&! echo \"$o\"|grep -qE '[0-9]+ (skipped|failed|flaky|did not run)'&&o=$(npx playwright test e2e/device-switch.spec.ts --reporter=line 2>&1);echo \"$o\"|tail -4;echo \"$o\"|grep -qE '[1-9][0-9]* passed'&&! echo \"$o\"|grep -qE '[0-9]+ (skipped|failed|flaky|did not run)'";
  assert.deepEqual(parseDecomposableCheck({
    service: "cams-app",
    argv: ["claim", "cmd", "T-3", t3Cmd],
    expected: "T-3: pass",
  }), {
    source: "parsed",
    steps: [
      { kind: "playwright-claim-file", cwd: "/app/web", file: "e2e/mock-flow.spec.ts" },
      { kind: "playwright-claim-file", cwd: "/app/web", file: "e2e/device-switch.spec.ts" },
    ],
  });

  // Strict rejections: non-pin e2e id, mismatched expected, AC-1 combined command, path traversal, arbitrary sh -c, baseline-delta
  assert.equal(parseDecomposableCheck({ service: "cams-app", argv: ["claim", "e2e", "AC-1"], expected: "AC-1: pass" }), null);
  assert.equal(parseDecomposableCheck({ service: "cams-app", argv: ["claim", "e2e", "P-1.1"], expected: "DIFFERENT" }), null);
  assert.equal(parseDecomposableCheck({ service: "cams-app", argv: ["claim", "cmd", "T-2", t2Cmd.replace("e2e/mock-exam.spec.ts", "../escape.spec.ts")], expected: "T-2: pass" }), null);
  assert.equal(parseDecomposableCheck({ service: "cams-app", argv: ["claim", "cmd", "AC-1", "cd web && node scripts/vitest-title.mjs a.test.ts 'P-1.2 ' && npx playwright test e2e/auth.spec.ts"], expected: "AC-1: pass" }), null);
  assert.equal(parseDecomposableCheck({ service: "cams-app", argv: ["sh", "-c", "cd /app/web && npx playwright test e2e/auth.spec.ts && echo ok"], expected: "ok" }), null);
  assert.equal(parseDecomposableCheck({ service: "cams-app", argv: ["claim", "e2e", "P-1.1"], expected: "P-1.1: pass", strategy: "baseline-delta" }), null);
});

test("verifyPlaywrightFileReport and verifyPlaywrightPinReport enforce strict Playwright 1.66.0 JSON semantics", () => {
  // File verifier normalizes config.rootDir ("/app/web/e2e") against workDir ("/app/web") + "e2e/*.spec.ts"
  const fileReport = {
    config: { rootDir: "/app/web/e2e" },
    errors: [],
    specs: [
      { file: "mock-exam.spec.ts", titles: [], title: "P-1.3 timer", tests: [pwPassTest(200)] },
      { file: "flaky.spec.ts", titles: [], title: "flaky", tests: [{ projectId: "chromium", projectName: "chromium", status: "flaky", expectedStatus: "passed", results: [{ status: "failed", duration: 10 }, { status: "passed", duration: 20 }] }] },
      { file: "skipped.spec.ts", titles: [], title: "skipped", tests: [{ projectId: "chromium", projectName: "chromium", status: "skipped", expectedStatus: "skipped", results: [] }] },
      { file: "expected-fail.spec.ts", titles: [], title: "fail", tests: [{ projectId: "chromium", projectName: "chromium", status: "expected", expectedStatus: "failed", results: [{ status: "failed", duration: 10 }] }] },
      { file: "empty.spec.ts", titles: [], title: "empty", tests: [] },
    ],
  };
  const vf = verifyPlaywrightFileReport(fileReport, "/app/web", [
    "e2e/mock-exam.spec.ts",
    "e2e/flaky.spec.ts",
    "e2e/skipped.spec.ts",
    "e2e/expected-fail.spec.ts",
    "e2e/empty.spec.ts",
    "e2e/missing.spec.ts",
  ]);
  assert.deepEqual(vf.passed.get("e2e/mock-exam.spec.ts"), { passedCount: 1, totalCount: 1, durationMs: 200 });
  assert.equal(vf.passed.has("e2e/flaky.spec.ts"), false);
  assert.equal(vf.passed.has("e2e/skipped.spec.ts"), false);
  assert.equal(vf.passed.has("e2e/expected-fail.spec.ts"), false);
  assert.equal(vf.passed.has("e2e/empty.spec.ts"), false);
  assert.deepEqual(vf.missing, ["e2e/missing.spec.ts"]);
  assert.deepEqual(vf.unexpected, []);

  // Unexpected extra file fails the whole file batch
  const extraFileReport = {
    config: { rootDir: "/app/web/e2e" },
    errors: [],
    specs: [
      { file: "mock-exam.spec.ts", titles: [], title: "P-1.3", tests: [pwPassTest(50)] },
      { file: "auth.spec.ts", titles: [], title: "P-1.1", tests: [pwPassTest(50)] },
    ],
  };
  const vx = verifyPlaywrightFileReport(extraFileReport, "/app/web", ["e2e/mock-exam.spec.ts"]);
  assert.equal(vx.passed.size, 0);
  assert.deepEqual(vx.unexpected, ["/app/web/e2e/auth.spec.ts"]);
  assert.match(vx.failed.get("e2e/mock-exam.spec.ts"), /unexpected test file\(s\)/);

  // Envelope errors: missing errors array, non-empty errors, or relative rootDir reject everything
  assert.ok(verifyPlaywrightFileReport({ config: { rootDir: "/app/web/e2e" }, specs: [] }, "/app/web", ["e2e/a.spec.ts"]).envelopeError);
  assert.ok(verifyPlaywrightFileReport({ config: { rootDir: "/app/web/e2e" }, errors: [{ message: "globalSetup boom" }], specs: [] }, "/app/web", ["e2e/a.spec.ts"]).envelopeError);
  assert.ok(verifyPlaywrightFileReport({ config: { rootDir: "e2e" }, errors: [], specs: [] }, "/app/web", ["e2e/a.spec.ts"]).envelopeError);

  // Pin verifier: multi-pin test credits every pin independently, multi-test pin requires all tests to pass, P-1.1 does not match P-1.10
  const pinReport = {
    config: { rootDir: "/app/web/e2e" },
    errors: [],
    specs: [
      { file: "mock-flow.spec.ts", titles: [], title: "P-1.8 P-1.9 P-1.10 mock resumes across relaunch", tests: [pwPassTest(300)] },
      { file: "mobile.spec.ts", titles: [], title: "P-1.25 /practice layout", tests: [pwPassTest(100)] },
      { file: "mobile.spec.ts", titles: [], title: "P-1.25 /mock layout", tests: [pwPassTest(110)] },
      { file: "mobile.spec.ts", titles: [], title: "P-1.26 /practice clip", tests: [pwPassTest(90)] },
      { file: "mobile.spec.ts", titles: [], title: "P-1.26 /mock clip", tests: [{ projectId: "chromium", projectName: "chromium", status: "unexpected", expectedStatus: "passed", results: [{ status: "failed", duration: 80 }] }] },
    ],
  };
  const vp = verifyPlaywrightPinReport(pinReport, ["P-1.1", "P-1.8", "P-1.9", "P-1.10", "P-1.25", "P-1.26"]);
  assert.deepEqual(vp.missing, ["P-1.1"], "P-1.1 must not match P-1.10");
  assert.deepEqual(vp.passed.get("P-1.8"), { passedCount: 1, totalCount: 1, durationMs: 300 });
  assert.deepEqual(vp.passed.get("P-1.9"), { passedCount: 1, totalCount: 1, durationMs: 300 });
  assert.deepEqual(vp.passed.get("P-1.10"), { passedCount: 1, totalCount: 1, durationMs: 300 });
  assert.deepEqual(vp.passed.get("P-1.25"), { passedCount: 2, totalCount: 2, durationMs: 210 });
  assert.equal(vp.passed.has("P-1.26"), false, "multi-test pin fails if any matching test fails");
  assert.match(vp.failed.get("P-1.26"), /1 of 2 matching test/);

  // Helper checks: parseClaimProbeOutput & buildPlaywrightRunnerArgv
  assert.deepEqual(parseClaimProbeOutput(`${CLAIM_PROBE_PREFIX} /usr/local/bin/claim ${KNOWN_CLAIM_HASH} 1\n`), {
    path: "/usr/local/bin/claim",
    sha256: KNOWN_CLAIM_HASH,
    hasWebDir: true,
  });
  const pinArgv = buildPlaywrightRunnerArgv({ cwd: "/app/web", pins: ["P-1.1", "P-1.10"], preBuildNext: true });
  assert.ok(pinArgv[2].includes("PLAYWRIGHT_JSON_OUTPUT_FILE="));
  assert.ok(pinArgv[2].includes("'(?:P-1\\.1 |P-1\\.10 )'"));
  assert.equal(extractPlaywrightJson(pwReport({ specs: [] }))?.config?.rootDir, "/app/web/e2e");
});

test("digest-verified Playwright claim e2e and claim cmd checks batch into separate file and pin runs with provenance", async (t) => {
  const root = tmpRoot("rt-pw-batch-");
  const pathBefore = process.env.PATH;
  t.after(() => {
    process.env.PATH = pathBefore;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const state = path.join(root, "state");
  const dock = installFakeDocker(root, {
    exec: [
      {
        when: "__SR_CLAIM_PROBE__",
        stdout: `${CLAIM_PROBE_PREFIX} /usr/local/bin/claim ${KNOWN_CLAIM_HASH} 1\n`,
      },
      {
        when: "npx playwright test 'e2e/mock-exam.spec.ts' 'e2e/mock-flow.spec.ts' 'e2e/device-switch.spec.ts' --reporter=json",
        stdout: pwReport({
          specs: [
            { file: "mock-exam.spec.ts", titles: [], title: "P-1.3 timer", tests: [pwPassTest(100)] },
            { file: "mock-flow.spec.ts", titles: [], title: "P-1.8 P-1.9 flow", tests: [pwPassTest(180)] },
            { file: "device-switch.spec.ts", titles: [], title: "P-1.13 switch", tests: [pwPassTest(140)] },
          ],
        }),
      },
      {
        when: "npx playwright test -g '(?:P-1\\.8 |P-1\\.9 |P-1\\.25 )' --reporter=json",
        stdout: pwReport({
          specs: [
            { file: "mock-flow.spec.ts", titles: [], title: "P-1.8 P-1.9 flow", tests: [pwPassTest(180)] },
            { file: "mobile.spec.ts", titles: [], title: "P-1.25 /practice", tests: [pwPassTest(90)] },
            { file: "mobile.spec.ts", titles: [], title: "P-1.25 /mock", tests: [pwPassTest(95)] },
          ],
        }),
      },
    ],
  });
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const run = "i-55555555-2222-4333-8444-555555555555";
  const dep = await store.start(run, { key: "merge:1", repos: [{ dir: repo }] });
  try {
    const batch = new Map();
    const t2Cmd = "cd web&&o=$(npx playwright test e2e/mock-exam.spec.ts --reporter=line 2>&1);echo \"$o\"|tail -4;echo \"$o\"|grep -qE '[1-9][0-9]* passed'&&! echo \"$o\"|grep -qE '[0-9]+ (skipped|failed|flaky|did not run)'";
    const t3Cmd = "cd web&&o=$(npx playwright test e2e/mock-flow.spec.ts --reporter=line 2>&1);echo \"$o\"|tail -4;echo \"$o\"|grep -qE '[1-9][0-9]* passed'&&! echo \"$o\"|grep -qE '[0-9]+ (skipped|failed|flaky|did not run)'&&o=$(npx playwright test e2e/device-switch.spec.ts --reporter=line 2>&1);echo \"$o\"|tail -4;echo \"$o\"|grep -qE '[1-9][0-9]* passed'&&! echo \"$o\"|grep -qE '[0-9]+ (skipped|failed|flaky|did not run)'";
    const defs = [
      { deployment_id: dep.deployment_id, service: "web", claim: "T-2", argv: ["claim", "cmd", "T-2", t2Cmd], expected: "T-2: pass", observation: "T-2", lifecycle: true },
      { deployment_id: dep.deployment_id, service: "web", claim: "T-3", argv: ["claim", "cmd", "T-3", t3Cmd], expected: "T-3: pass", observation: "T-3", lifecycle: true },
      { deployment_id: dep.deployment_id, service: "web", claim: "P-1.8", argv: ["claim", "e2e", "P-1.8"], expected: "P-1.8: pass", observation: "P-1.8", lifecycle: true },
      { deployment_id: dep.deployment_id, service: "web", claim: "P-1.9", argv: ["claim", "e2e", "P-1.9"], expected: "P-1.9: pass", observation: "P-1.9", lifecycle: true },
      { deployment_id: dep.deployment_id, service: "web", claim: "P-1.25", argv: ["claim", "e2e", "P-1.25"], expected: "P-1.25: pass", observation: "P-1.25", lifecycle: true },
    ];
    const stats = await store.prewarmFileBatch(run, { deployment_id: dep.deployment_id, service: "web", checks: defs, timeout_sec: 600 }, batch);
    assert.equal(stats.batched, 2, "1 file batch + 1 pin batch");
    assert.equal(stats.solo, 0);

    const receipts = [];
    for (const def of defs) receipts.push(await store.check(run, def, 600, batch));
    assert.equal(receipts.every((r) => r.outcome === "verified"), true);
    assert.equal(dock.calls().filter(({ sub }) => sub === "exec").length, 3, "1 claim probe + 1 file batch + 1 pin batch across 5 claims");
    assert.ok(receipts[2].file_proofs[0].batch_execution_id);
    assert.equal(receipts[2].file_proofs[0].batch_execution_id, receipts[3].file_proofs[0].batch_execution_id, "pins share batch_execution_id");
    assert.equal(receipts[2].file_proofs[0].pin, "P-1.8");
    assert.equal(receipts[4].file_proofs[0].passed_tests, 2);
  } finally {
    await store.stop(run, dep.deployment_id);
  }
});

test("Playwright claim wrapper falls back verbatim when digest mismatches or /app/web is absent", async (t) => {
  const root = tmpRoot("rt-pw-fallback-verbatim-");
  const pathBefore = process.env.PATH;
  t.after(() => {
    process.env.PATH = pathBefore;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const state = path.join(root, "state");
  const dock = installFakeDocker(root, {
    exec: [
      {
        when: "__SR_CLAIM_PROBE__",
        stdout: `${CLAIM_PROBE_PREFIX} /usr/local/bin/claim ${"0".repeat(64)} 1\n`,
      },
      {
        when: "claim e2e P-1.1",
        stdout: "P-1.1: pass\n",
      },
    ],
  });
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const run = "i-66666666-2222-4333-8444-555555555555";
  const dep = await store.start(run, { key: "merge:1", repos: [{ dir: repo }] });
  try {
    const batch = new Map();
    const def = { deployment_id: dep.deployment_id, service: "web", claim: "P-1.1", argv: ["claim", "e2e", "P-1.1"], expected: "P-1.1: pass", observation: "P-1.1", lifecycle: true };
    await store.prewarmFileBatch(run, { deployment_id: dep.deployment_id, service: "web", checks: [def] }, batch);
    const r = await store.check(run, def, 600, batch);
    assert.equal(r.outcome, "verified");
    assert.equal(Object.hasOwn(r, "file_proofs"), false, "verbatim fallback produces an ordinary receipt");
    assert.equal(dock.calls().filter(({ sub }) => sub === "exec").length, 2, "1 probe + 1 verbatim claim exec");
  } finally {
    await store.stop(run, dep.deployment_id);
  }
});

test("Playwright pin batch recursively bisects on non-zero failure, crediting only clean zero-exit halves and isolating the failing pin", async (t) => {
  const root = tmpRoot("rt-pw-bisect-");
  const pathBefore = process.env.PATH;
  t.after(() => {
    process.env.PATH = pathBefore;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const state = path.join(root, "state");
  const dock = installFakeDocker(root, {
    exec: [
      {
        when: "__SR_CLAIM_PROBE__",
        stdout: `${CLAIM_PROBE_PREFIX} /usr/local/bin/claim ${KNOWN_CLAIM_HASH} 1\n`,
      },
      {
        when: "-g '(?:P-1\\.1 |P-1\\.3 |P-1\\.4 |P-1\\.5 )'",
        stdout: pwReport({
          specs: [
            { file: "auth.spec.ts", titles: [], title: "P-1.1 auth", tests: [pwPassTest(50)] },
            { file: "mock-exam.spec.ts", titles: [], title: "P-1.3 timer", tests: [pwPassTest(50)] },
            { file: "mock-exam.spec.ts", titles: [], title: "P-1.4 broken", tests: [{ projectId: "chromium", projectName: "chromium", status: "unexpected", expectedStatus: "passed", results: [{ status: "failed", duration: 50 }] }] },
            { file: "mock-exam.spec.ts", titles: [], title: "P-1.5 good", tests: [pwPassTest(50)] },
          ],
        }),
        status: 1,
      },
      {
        when: "-g '(?:P-1\\.1 |P-1\\.3 )'",
        stdout: pwReport({
          specs: [
            { file: "auth.spec.ts", titles: [], title: "P-1.1 auth", tests: [pwPassTest(50)] },
            { file: "mock-exam.spec.ts", titles: [], title: "P-1.3 timer", tests: [pwPassTest(50)] },
          ],
        }),
        status: 0,
      },
      {
        when: "-g '(?:P-1\\.4 |P-1\\.5 )'",
        stdout: pwReport({
          specs: [
            { file: "mock-exam.spec.ts", titles: [], title: "P-1.4 broken", tests: [{ projectId: "chromium", projectName: "chromium", status: "unexpected", expectedStatus: "passed", results: [{ status: "failed", duration: 50 }] }] },
            { file: "mock-exam.spec.ts", titles: [], title: "P-1.5 good", tests: [pwPassTest(50)] },
          ],
        }),
        status: 1,
      },
      {
        when: "-g 'P-1\\.4 '",
        stdout: pwReport({
          specs: [
            { file: "mock-exam.spec.ts", titles: [], title: "P-1.4 broken", tests: [{ projectId: "chromium", projectName: "chromium", status: "unexpected", expectedStatus: "passed", results: [{ status: "failed", duration: 50 }] }] },
          ],
        }),
        status: 1,
      },
      {
        when: "-g 'P-1\\.5 '",
        stdout: pwReport({
          specs: [
            { file: "mock-exam.spec.ts", titles: [], title: "P-1.5 good", tests: [pwPassTest(50)] },
          ],
        }),
        status: 0,
      },
    ],
  });
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const run = "i-77777777-2222-4333-8444-555555555555";
  const dep = await store.start(run, { key: "merge:1", repos: [{ dir: repo }] });
  try {
    const batch = new Map();
    const defs = ["P-1.1", "P-1.3", "P-1.4", "P-1.5"].map((p) => ({
      deployment_id: dep.deployment_id,
      service: "web",
      claim: p,
      argv: ["claim", "e2e", p],
      expected: `${p}: pass`,
      observation: p,
      lifecycle: true,
    }));
    await store.prewarmFileBatch(run, { deployment_id: dep.deployment_id, service: "web", checks: defs }, batch);
    const rs = [];
    for (const d of defs) rs.push(await store.check(run, d, 600, batch));
    assert.equal(rs[0].outcome, "verified", "P-1.1 credited from zero-exit left half");
    assert.equal(rs[1].outcome, "verified", "P-1.3 credited from zero-exit left half");
    assert.equal(rs[2].outcome, "blocked", "P-1.4 isolated as failing");
    assert.match(rs[2].reason, /did not pass strictly/);
    assert.equal(rs[3].outcome, "verified", "P-1.5 credited from zero-exit solo");
    assert.equal(dock.calls().filter(({ sub }) => sub === "exec").length, 6, "1 probe + 5 bisection executions");
  } finally {
    await store.stop(run, dep.deployment_id);
  }
});

test("Playwright batch fails fast without bisection retries on prebuild failure or unexpected extra files", async (t) => {
  const root = tmpRoot("rt-pw-failfast-");
  const pathBefore = process.env.PATH;
  t.after(() => {
    process.env.PATH = pathBefore;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const state = path.join(root, "state");
  const dock = installFakeDocker(root, {
    exec: [
      {
        when: "__SR_CLAIM_PROBE__",
        stdout: `${CLAIM_PROBE_PREFIX} /usr/local/bin/claim ${KNOWN_CLAIM_HASH} 1\n`,
      },
      {
        when: "npx playwright test 'e2e/mock-exam.spec.ts' 'e2e/mobile.spec.ts' --reporter=json",
        stdout: pwReport({
          specs: [
            { file: "mock-exam.spec.ts", titles: [], title: "P-1.3", tests: [pwPassTest(30)] },
            { file: "mobile.spec.ts", titles: [], title: "P-1.25", tests: [pwPassTest(30)] },
            { file: "auth.spec.ts", titles: [], title: "P-1.1", tests: [pwPassTest(30)] },
          ],
        }),
        status: 0,
      },
      {
        when: "-g '(?:P-1\\.1 |P-1\\.3 )'",
        stdout: `${PW_PREBUILD_FAILED}\nNext.js build error\n`,
        status: 1,
      },
    ],
  });
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const run = "i-88888888-2222-4333-8444-555555555555";
  const dep = await store.start(run, { key: "merge:1", repos: [{ dir: repo }] });
  try {
    const batch = new Map();
    const t2Cmd = "cd web&&o=$(npx playwright test e2e/mock-exam.spec.ts --reporter=line 2>&1);echo \"$o\"|tail -4;echo \"$o\"|grep -qE '[1-9][0-9]* passed'&&! echo \"$o\"|grep -qE '[0-9]+ (skipped|failed|flaky|did not run)'";
    const t6Cmd = "cd web&&o=$(npx playwright test e2e/mobile.spec.ts --reporter=line 2>&1);echo \"$o\"|tail -4;echo \"$o\"|grep -qE '[1-9][0-9]* passed'&&! echo \"$o\"|grep -qE '[0-9]+ (skipped|failed|flaky|did not run)'";
    const defs = [
      { deployment_id: dep.deployment_id, service: "web", claim: "T-2", argv: ["claim", "cmd", "T-2", t2Cmd], expected: "T-2: pass", observation: "T-2", lifecycle: true },
      { deployment_id: dep.deployment_id, service: "web", claim: "T-6", argv: ["claim", "cmd", "T-6", t6Cmd], expected: "T-6: pass", observation: "T-6", lifecycle: true },
      { deployment_id: dep.deployment_id, service: "web", claim: "P-1.1", argv: ["claim", "e2e", "P-1.1"], expected: "P-1.1: pass", observation: "P-1.1", lifecycle: true },
      { deployment_id: dep.deployment_id, service: "web", claim: "P-1.3", argv: ["claim", "e2e", "P-1.3"], expected: "P-1.3: pass", observation: "P-1.3", lifecycle: true },
    ];
    await store.prewarmFileBatch(run, { deployment_id: dep.deployment_id, service: "web", checks: defs }, batch);
    const rs = [];
    for (const d of defs) rs.push(await store.check(run, d, 600, batch));
    assert.equal(rs.every((r) => r.outcome === "blocked"), true);
    assert.match(rs[0].reason, /unexpected test file\(s\)/);
    assert.match(rs[2].reason, /prebuild \(next build\) failed/);
    assert.equal(dock.calls().filter(({ sub }) => sub === "exec").length, 3, "1 probe + 1 unexpected-file fail-fast + 1 prebuild fail-fast (0 retries)");
  } finally {
    await store.stop(run, dep.deployment_id);
  }
});

test("buildPlaywrightRunnerArgv compacts real nested Playwright 1.66.0 JSON suites/specs/tests into strict verifier input", async () => {
  const { execFileSync } = await import("node:child_process");
  const root = tmpRoot("rt-pw-compact-");
  try {
    const rawReportPath = path.join(root, "raw-pw.json");
    // Mirrors Playwright 1.66.0 JSONReporter output: nested file -> describe -> specs -> tests -> results (with bulky attachments)
    fs.writeFileSync(rawReportPath, JSON.stringify({
      config: { rootDir: "/app/web/e2e", workers: 1 },
      errors: [],
      suites: [
        {
          title: "auth.spec.ts",
          file: "auth.spec.ts",
          specs: [
            {
              title: "P-1.1 an allowlisted test login reaches the API",
              ok: true,
              tests: [{
                projectId: "chromium",
                projectName: "chromium",
                expectedStatus: "passed",
                status: "expected",
                results: [{ status: "passed", duration: 420, stdout: [{ text: "huge log".repeat(500) }], attachments: [{ name: "trace", path: "/tmp/trace.zip" }] }],
              }],
            },
          ],
          suites: [
            {
              title: "without a session",
              file: "auth.spec.ts",
              specs: [
                {
                  title: "P-1.1 GET /api/questions returns 401 JSON",
                  ok: true,
                  tests: [{
                    projectId: "chromium",
                    projectName: "chromium",
                    expectedStatus: "passed",
                    status: "expected",
                    results: [{ status: "passed", duration: 85 }],
                  }],
                },
              ],
              suites: [],
            },
          ],
        },
        {
          title: "mock-flow.spec.ts",
          file: "mock-flow.spec.ts",
          specs: [
            {
              title: "P-1.8 P-1.9 P-1.10 mock resumes across relaunch",
              ok: true,
              tests: [{
                projectId: "chromium",
                projectName: "chromium",
                expectedStatus: "passed",
                status: "expected",
                results: [{ status: "passed", duration: 910 }],
              }],
            },
          ],
          suites: [],
        },
      ],
    }));
    const argv = buildPlaywrightRunnerArgv({ cwd: "/app/web", pins: ["P-1.1", "P-1.8", "P-1.9", "P-1.10"], preBuildNext: false });
    const match = argv[2].match(/node -e '([^']+)'/);
    assert.ok(match, "runner argv includes in-container JSON compactor");
    const compactedStdout = execFileSync(process.execPath, ["-e", match[1], rawReportPath], { encoding: "utf8" });
    assert.equal(compactedStdout.includes("huge log"), false, "bulky stdout/attachments are stripped");
    const compacted = extractPlaywrightJson(`${PW_JSON_BEGIN}\n${compactedStdout}\n${PW_JSON_END}\n`);
    const vp = verifyPlaywrightPinReport(compacted, ["P-1.1", "P-1.8", "P-1.9", "P-1.10"]);
    assert.deepEqual(vp.passed.get("P-1.1"), { passedCount: 2, totalCount: 2, durationMs: 505 });
    assert.deepEqual(vp.passed.get("P-1.8"), { passedCount: 1, totalCount: 1, durationMs: 910 });
    assert.deepEqual(vp.passed.get("P-1.9"), { passedCount: 1, totalCount: 1, durationMs: 910 });
    assert.deepEqual(vp.passed.get("P-1.10"), { passedCount: 1, totalCount: 1, durationMs: 910 });
    const vf = verifyPlaywrightFileReport(compacted, "/app/web", ["e2e/auth.spec.ts", "e2e/mock-flow.spec.ts"]);
    assert.deepEqual(vf.passed.get("e2e/auth.spec.ts"), { passedCount: 2, totalCount: 2, durationMs: 505 });
    assert.deepEqual(vf.passed.get("e2e/mock-flow.spec.ts"), { passedCount: 1, totalCount: 1, durationMs: 910 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
