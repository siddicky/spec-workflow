// Tests for Encore/PHP runtime proof file-level memoization, runner batching + solo fallback,
// per-service concurrency, deployment snapshot caching, and async record_wave_merge job/poll.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { deploymentStore } from "../server/orbstack.mjs";
import {
  JSON_BEGIN,
  JSON_END,
  buildVitestRunnerArgv,
  parseDecomposableCheck,
  synthesizeCheckArgv,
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
