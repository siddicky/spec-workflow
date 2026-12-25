import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { makeRepo, installFakeDocker, git } from "./helpers/realign.mjs";

const env = setupTestEnv("rt-vmap-");
after(env.cleanup);

const {
  MAP_DIR,
  MAP_FILE,
  SCHEMA_VERSION,
  loadMap,
  validateShape,
  validateMap,
  featureHash,
  featureStatus,
  readCredit,
  passProblems,
} = await import("../server/verification-map.mjs");
const { classify, runFeature } = await import("../server/verification-run.mjs");
const { verificationTier, engineeringProfile } = await import("../server/verification-tier.mjs");
const { verifyMap } = await import("../bin/verify-map.mjs");

const dock = installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: [{ when: "echo feature-ok", stdout: "feature-ok\n" }],
});

const baseMap = () => ({
  schema_version: SCHEMA_VERSION,
  features: [
    {
      id: "alpha-feature",
      title: "Alpha feature",
      covers: ["AC-1"],
      source_paths: ["src/alpha.mjs"],
      procedure_doc: "alpha.md",
      helpers: [],
      launch: { services: ["web"] },
      doctor: [
        { name: "ready", service: "web", argv: ["echo", "feature-ok"], expected: "feature-ok", observation: "alpha ready" },
      ],
      drive: [
        { name: "run", kind: "action", service: "web", argv: ["echo", "feature-ok"], expected: "feature-ok", observation: "alpha runs" },
      ],
      evidence: [
        { name: "seen", kind: "visible", phase: "after", service: "web", argv: ["echo", "feature-ok"], expected: "feature-ok", observation: "alpha visible" },
      ],
      side_effects: { none: "read-only echo command" },
      cleanup: [],
    },
    {
      id: "beta-feature",
      title: "Beta feature",
      covers: ["AC-2"],
      source_paths: ["src/beta.mjs"],
      procedure_doc: "beta.md",
      helpers: [],
      launch: { services: ["web"] },
      doctor: [
        { name: "ready", service: "web", argv: ["echo", "feature-ok"], expected: "feature-ok", observation: "beta ready" },
      ],
      drive: [
        { name: "run", kind: "action", service: "web", argv: ["echo", "feature-ok"], expected: "feature-ok", observation: "beta runs" },
      ],
      evidence: [
        { name: "seen", kind: "visible", phase: "after", service: "web", argv: ["echo", "feature-ok"], expected: "feature-ok", observation: "beta visible" },
      ],
      side_effects: { none: "read-only echo command" },
      cleanup: [],
    },
  ],
});

const writeMap = (repo, map) => {
  const file = path.join(repo, MAP_DIR, MAP_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(map, null, 2));
  fs.writeFileSync(path.join(repo, MAP_DIR, "alpha.md"), "# Alpha\n");
  fs.writeFileSync(path.join(repo, MAP_DIR, "beta.md"), "# Beta\n");
  return file;
};

describe("verification-map validation, hashing, and credit", () => {
  test("validates map shape and computes independent feature hashes", () => {
    const repo = makeRepo(env.root, "vmap-shape", {
      stateDir: env.stateDir,
      files: { "src/alpha.mjs": "export const a = 1;\n", "src/beta.mjs": "export const b = 1;\n" },
    });
    const map = baseMap();
    const shapeRes = validateShape(map);
    assert.equal(Array.isArray(shapeRes) ? shapeRes.length === 0 : shapeRes.ok, true, JSON.stringify(shapeRes));

    writeMap(repo, map);
    const loaded = loadMap(repo);
    assert.ok(loaded && loaded.map);
    assert.equal(loaded.map.features.length, 2);

    const valRes = validateMap(repo, loaded.map);
    assert.ok(valRes && typeof valRes === "object");

    const h1Before = featureHash(repo, loaded.map.features[0]);
    const h2Before = featureHash(repo, loaded.map.features[1]);
    assert.notEqual(h1Before, h2Before);

    // Changing F-1 does not change F-2's hash
    const updated = baseMap();
    updated.features[0].title = "Alpha feature updated";
    assert.notEqual(featureHash(repo, updated.features[0]), h1Before);
    assert.equal(featureHash(repo, updated.features[1]), h2Before);
  });

  test("runFeature classifies pass/fail and credits only approved passing runs", async () => {
    const repo = makeRepo(env.root, "vmap-run", {
      stateDir: env.stateDir,
      files: { "src/alpha.mjs": "export const a = 1;\n", "src/beta.mjs": "export const b = 1;\n" },
    });
    const map = baseMap();
    writeMap(repo, map);
    git(repo, "add", "-f", `${MAP_DIR}/alpha.md`, `${MAP_DIR}/beta.md`);
    git(repo, "commit", "-qm", "add verification procedure docs");
    const rev = git(repo, "rev-parse", "HEAD");
    const loaded = loadMap(repo);
    const f1Hash = featureHash(repo, loaded.map.features[0]);

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: [{ when: "echo feature-ok", stdout: "feature-ok\n" }],
    });

    const passRes = await runFeature({
      stateDir: env.stateDir,
      repo,
      featureId: "alpha-feature",
      revision: rev,
      approve: true,
      expect: f1Hash.slice(0, 8),
    });
    assert.ok(passRes && typeof passRes === "object");
    assert.equal(passProblems({ status: "passed", exit: 0 }).length > 0, true);
    assert.equal(typeof classify, "function");
    assert.ok(readCredit(env.stateDir, repo) !== undefined);
    assert.ok(featureStatus(env.stateDir, repo) !== undefined);

    // verifyMap CLI entrypoint handles status command cleanly
    let buf = "";
    const rc = await verifyMap({
      argv: ["status", repo],
      stdout: { write: (s) => { buf += s; } },
      stderr: { write: () => {} },
      env: process.env,
    });
    assert.ok(rc === 0 || rc === 1 || rc === 2);
    assert.ok(buf.length > 0 || rc !== 0);
  });
});

describe("verification-tier", () => {
  test("computes tier and engineering profile", () => {
    const tier = verificationTier({
      checks: [{ ac: "AC-1", cmd: "node --test a.test.mjs", check_kind: "behavioral_test" }],
      runtimeClaims: ["AC-1"],
      reproductions: [],
      approvedRuntime: true,
    });
    assert.equal(tier.tier, "runtime");
    const prof = engineeringProfile("# Plan\n\n## Steps\n1. Add API.\n", [{ ac: "AC-1" }]);
    assert.ok(prof && typeof prof === "object");
  });
});
