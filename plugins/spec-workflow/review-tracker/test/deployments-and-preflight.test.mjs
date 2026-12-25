import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import {
  recipeFor,
  makeRepo,
  installFakeDocker,
  claimsOf,
  runtimeFor,
  execRules,
  writePlan,
  receiptsOf,
  refused,
} from "./helpers/realign.mjs";

const env = setupTestEnv("rt-deploy-");
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const { RECIPE_DIR, RECIPE_FILE, readPassRecord } = await import("../server/environment.mjs");
const { parseMemBytes, prerequisiteProbes } = await import("../server/env-preflight.mjs");
const {
  buildVitestRunnerArgv,
  verifyVitestJsonReport,
  buildPlaywrightRunnerArgv,
  verifyPlaywrightFileReport,
  verifyPlaywrightPinReport,
  buildBashScriptArgv,
  structuredCheckProblem,
} = await import("../server/runtime-proof-batch.mjs");

const dock = installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(claimsOf({ steps: 1 })),
});

describe("approved deployments and receipts", () => {
  test("starts deployment, runs claim check with secret redaction, stops cleanly", async () => {
    const secretVal = "SUPER_SECRET_TOKEN_12345";
    const repo = makeRepo(env.root, "dep-ok", {
      stateDir: env.stateDir,
      recipe: "none",
      files: { "src/app.mjs": "export const ok = true;\n" },
    });
    fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), ".env.secret\n");
    fs.writeFileSync(path.join(repo, ".env.secret"), `API_TOKEN=${secretVal}\n`);
    const { installRecipe } = await import("./helpers/realign.mjs");
    installRecipe(repo, env.stateDir, {
      recipe: recipeFor({
        secret_files: [".env.secret"],
        compose: { services: { web: { build: { context: "." } } } },
      }),
      approve: true,
    });

    const run = await tools.create_run.run({
      name: "dep-review",
      lanes: ["codex"],
      base_dir: repo,
      snapshot: "1".repeat(64),
      confirmation_scope: "full",
      runtime: {},
    });

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: [
        { when: "echo secret", stdout: `ok token=${secretVal}\n` },
        { when: "echo AC-1: ok", stdout: "AC-1: ok\n" },
      ],
    });

    const started = await tools.start_deployment.run({ run_id: run.run_id });
    assert.ok(started.deployment_id);

    const status = await tools.get_deployment_status.run({ run_id: run.run_id, deployment_id: started.deployment_id });
    assert.equal(status.status, "ready");

    const checked = await tools.run_claim_check.run({
      run_id: run.run_id,
      deployment_id: started.deployment_id,
      claim: "AC-1",
      service: "web",
      argv: ["echo", "secret"],
      expected: "ok",
      observation: "ran check",
    });
    const receiptId = checked.id ?? checked.evidence_id ?? checked.receipt_id;
    assert.match(String(receiptId), /^E-[0-9a-f]+/);
    const receipts = receiptsOf(env.stateDir, run.run_id);
    assert.ok(receipts.length >= 1);
    assert.ok(!JSON.stringify(receipts).includes(secretVal), "secret value must be redacted from receipts");

    const stopped = await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: started.deployment_id });
    assert.equal(stopped.status, "stopped");
  });

  test("refuses alternate compose_file when repo has an approved recipe", async () => {
    const repo = makeRepo(env.root, "dep-approved-alt", {
      stateDir: env.stateDir,
      recipe: "approved",
      files: { "src/app.mjs": "export const ok = true;\n" },
    });
    const run = await tools.create_run.run({
      name: "dep-alt",
      lanes: ["codex"],
      base_dir: repo,
      snapshot: "2".repeat(64),
      confirmation_scope: "full",
      runtime: {},
    });
    const before = dock.calls().length;
    const msg = await refused(tools.start_deployment.run({ run_id: run.run_id, compose_file: "compose.yaml" }));
    assert.match(msg, /approved|recipe|compose_file/i);
    assert.equal(dock.calls().length, before, "Docker must not be called when compose_file overrides approved recipe");
    assert.ok(fs.existsSync(path.join(repo, RECIPE_DIR, RECIPE_FILE)));
  });
});

describe("env-preflight", () => {
  test("parseMemBytes and prerequisiteProbes", () => {
    assert.equal(parseMemBytes("2GiB"), 2 * 1024 ** 3);
    assert.equal(parseMemBytes("512MiB"), 512 * 1024 ** 2);
    assert.equal(parseMemBytes("invalid"), null);

    const { probes, unknown } = prerequisiteProbes([
      ["AC-1", { service: "web", argv: ["echo", "hi"], prerequisites: { executables: ["echo"] } }],
      ["AC-2", { service: "web", argv: ["echo", "bye"], prerequisites: { executables: ["echo"] } }],
      ["AC-3", { service: "api", argv: ["vitest", "run"] }],
    ]);
    assert.ok(probes.some((p) => p.service === "web" && p.name === "echo"));
    assert.ok(unknown.some((u) => u.claim === "AC-3"));
  });

  test("failed compose down leaves ready: false and allows stop_deployment retry", async () => {
    const repo = makeRepo(env.root, "preflight-down-fail", { stateDir: env.stateDir });
    const plan = writePlan(env.root, "preflight-down", { steps: 1 });
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 1 })),
      fail: { down: { status: 1, stderr: "simulated down failure" } },
    });

    const pre = await tools.preflight_impl_run.run({
      plan_path: plan,
      repo,
      path_env: process.env.PATH,
      qa_mcp_servers: { playwright: null },
      runtime: runtimeFor(claimsOf({ steps: 1 })),
    });
    assert.equal(pre.ready, false);
    assert.equal(readPassRecord(env.stateDir, repo), null);

    // Retry stop after clearing down failure if deployment_id was surfaced
    const stopItem = (pre.environment ?? []).find((e) => e.deployment_id);
    if (stopItem?.run_id && stopItem?.deployment_id) {
      dock.setControl({ model: { services: { web: { build: { context: "." } } } } });
      const stopped = await tools.stop_deployment.run({ run_id: stopItem.run_id, deployment_id: stopItem.deployment_id });
      assert.equal(stopped.status, "stopped");
    }

    // Passing preflight records pass record
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 1 })),
    });
    const ok = await tools.preflight_impl_run.run({
      plan_path: plan,
      repo,
      path_env: process.env.PATH,
      qa_mcp_servers: { playwright: null },
      runtime: runtimeFor(claimsOf({ steps: 1 })),
    });
    assert.equal(ok.ready, true, JSON.stringify(ok));
    assert.ok(readPassRecord(env.stateDir, repo));
  });
});

describe("runtime-proof-batch structured runners", () => {
  test("verifyVitestJsonReport requires >0 passing tests and zero skipped/failed/unexpected", () => {
    const argv = buildVitestRunnerArgv({ kind: "vitest", cwd: "/app", files: ["test/a.test.ts"] });
    assert.ok(Array.isArray(argv) && argv.length > 0);

    const good = {
      testResults: [
        {
          name: "/app/test/a.test.ts",
          status: "passed",
          assertionResults: [{ status: "passed" }],
          startTime: 0,
          endTime: 10,
        },
      ],
    };
    const rGood = verifyVitestJsonReport(good, "/app", ["test/a.test.ts"]);
    assert.equal(rGood.passed.size, 1);
    assert.equal(rGood.failed.size, 0);
    assert.deepEqual(rGood.missing, []);

    const skipped = {
      testResults: [
        {
          name: "/app/test/a.test.ts",
          status: "passed",
          assertionResults: [{ status: "skipped" }],
        },
      ],
    };
    const rSkip = verifyVitestJsonReport(skipped, "/app", ["test/a.test.ts"]);
    assert.equal(rSkip.passed.size, 0);
    assert.equal(rSkip.failed.size, 1);

    const empty = {
      testResults: [{ name: "/app/test/a.test.ts", status: "passed", assertionResults: [] }],
    };
    assert.equal(verifyVitestJsonReport(empty, "/app", ["test/a.test.ts"]).failed.size, 1);
  });

  test("verifyPlaywrightFileReport and verifyPlaywrightPinReport match pins exactly", () => {
    const pwArgv = buildPlaywrightRunnerArgv({ cwd: "/app/web", files: ["e2e/a.spec.ts"] });
    assert.ok(Array.isArray(pwArgv) && pwArgv.length > 0);
    assert.ok(Array.isArray(buildBashScriptArgv({ cwd: "/app", file: "scripts/check.sh" })));

    const report = {
      config: { rootDir: "/app/web" },
      errors: [],
      specs: [
        {
          file: "e2e/a.spec.ts",
          title: "P-1.10 unrelated longer pin",
          tests: [{ expectedStatus: "passed", status: "expected", results: [{ status: "passed", duration: 15 }] }],
        },
      ],
    };
    assert.equal(verifyPlaywrightFileReport(report, "/app/web", ["e2e/a.spec.ts"]).passed.size, 1);

    const pinRes = verifyPlaywrightPinReport(report, ["P-1.1", "P-1.10"]);
    assert.equal(pinRes.passed.has("P-1.10"), true);
    assert.equal(pinRes.passed.has("P-1.1"), false);
    assert.deepEqual(pinRes.missing, ["P-1.1"]);

    assert.equal(structuredCheckProblem({ service: "web", argv: ["echo", "ok"] }), null);
    assert.equal(typeof structuredCheckProblem({ runner: "bad", files: [] }), "string");
  });
});
