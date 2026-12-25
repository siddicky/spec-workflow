import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, initGitRepo, PLUGIN_ROOT, TRACKER_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-guard-");
after(env.cleanup);

const GUARD_SCRIPTS = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts");
const GUARD_RECORD = path.join(GUARD_SCRIPTS, "guard-record.mjs");
const GUARD_MAINTAIN = path.join(GUARD_SCRIPTS, "guard-maintain.mjs");
const TLC_CHECK = path.join(GUARD_SCRIPTS, "tlc-check.sh");
const TLC_FIXTURE = path.join(TRACKER_ROOT, "test", "fixtures", "tlc", "checkout");

const { canonicalize, canonicalJson, stateId, INIT_STATE, stateProblem } = await import(
  path.join(GUARD_SCRIPTS, "conformance", "traces.mjs")
);
const { expected, differingFields, masquerades } = await import(
  path.join(GUARD_SCRIPTS, "conformance", "abstraction.mjs")
);
const { verdictLine, traceIdsSha256 } = await import(
  path.join(GUARD_SCRIPTS, "conformance", "report.mjs")
);
const { readCoverage, driftReport } = await import(GUARD_MAINTAIN);

describe("tlc-check.sh preflight validation", () => {
  test("missing Property.md fails early with exit 2 and NOT CHECKED without invoking java", () => {
    const work = path.join(env.root, "tlc-missing");
    fs.cpSync(TLC_FIXTURE, work, { recursive: true });
    fs.rmSync(path.join(work, "Property.md"));

    const fakeBin = path.join(env.root, "fake-java-bin");
    const log = path.join(env.root, "java-called.log");
    fs.mkdirSync(fakeBin, { recursive: true });
    const javaStub = path.join(fakeBin, "java");
    fs.writeFileSync(javaStub, `#!/bin/sh\necho called >> "${log}"\nexit 0\n`);
    fs.chmodSync(javaStub, 0o755);

    const r = spawnSync("sh", [TLC_CHECK, "P-1.1", work], {
      encoding: "utf8",
      env: cleanChildEnv({ PATH: `${fakeBin}:${process.env.PATH}` }),
    });
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /NOT CHECKED/);
    assert.match(r.stdout + r.stderr, /Property\.md/);
    assert.equal(fs.existsSync(log), false, "fake java must never be invoked when Property.md is missing");
  });
});

describe("guard-record and guard-maintain", () => {
  test("guard-record rejects unapproved spec with --commit and writes nothing", () => {
    const repo = initGitRepo(path.join(env.root, "guard-repo"), { "src/a.mjs": "export const x = 1;\n" });
    const specsDir = path.join(repo.dir, ".claude", "specs");
    const modelDir = path.join(specsDir, "demo.guards", "KI-1");
    fs.cpSync(TLC_FIXTURE, modelDir, { recursive: true });
    fs.writeFileSync(path.join(specsDir, "demo.md"), "# Demo\n> Status: DRAFT\n");
    fs.writeFileSync(
      path.join(specsDir, "demo.known-issues.md"),
      "# Known issues\n\n| ID | Issue | Status |\n|---|---|---|\n| KI-1 | Sample issue | open |\n",
    );

    const r = spawnSync(
      process.execPath,
      [GUARD_RECORD, specsDir, "demo", "KI-1", modelDir, "--commit", repo.head()],
      { encoding: "utf8", env: cleanChildEnv({ HOME: env.home }) },
    );
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /APPROVED|status|refus/i);
    assert.equal(fs.existsSync(path.join(specsDir, "demo.guards.evidence")), false);
  });

  test("guard-maintain reads absent coverage cleanly and detects drift on changed source", () => {
    const repo = initGitRepo(path.join(env.root, "gm-repo"), { "src/a.mjs": "export const alpha = 1;\n" });
    const baseCommit = repo.head();
    const modelDir = path.join(repo.dir, "model");
    fs.mkdirSync(modelDir, { recursive: true });

    assert.deepEqual(readCoverage(modelDir), { absent: true });

    fs.writeFileSync(
      path.join(modelDir, "Coverage.json"),
      JSON.stringify({
        schema_version: 1,
        repos: { repo: { synced: baseCommit } },
        items: [
          {
            repo: "repo",
            path: "src/a.mjs",
            symbol: "alpha",
            definition: "^export const alpha",
            lines: [1, 1],
          },
        ],
      }),
    );

    const cov = readCoverage(modelDir);
    assert.ok(cov.coverage);
    const clean = driftReport(cov.coverage, { repo: repo.dir }, { head: { repo: baseCommit } });
    assert.equal(clean.findings, 0, JSON.stringify(clean));

    fs.writeFileSync(path.join(repo.dir, "src/a.mjs"), "export const alpha = 2;\n");
    repo.git("add", ".");
    repo.git("commit", "-qm", "mutate alpha");
    const drifted = driftReport(cov.coverage, { repo: repo.dir }, { head: { repo: repo.head() } });
    assert.ok(drifted.findings > 0, JSON.stringify(drifted));
  });
});

describe("conformance pure helpers", () => {
  test("traces, abstraction, and report helpers work deterministically", () => {
    assert.equal(canonicalJson(canonicalize({ b: 1, a: 2 })), '{"a":2,"b":1}');
    assert.match(stateId(INIT_STATE), /^[0-9a-f]{16}$/);
    assert.equal(stateProblem(INIT_STATE), null);

    const exp = expected(INIT_STATE);
    assert.ok(exp && typeof exp === "object");
    assert.deepEqual(differingFields(exp, exp), []);
    assert.equal(typeof masquerades(INIT_STATE), "boolean");

    assert.match(traceIdsSha256(["N-001", "N-002"]), /^[0-9a-f]{64}$/);
    const vl = verdictLine({ result: "PASS", replayed: true, tracesRun: 2, recorderSha256: "a".repeat(64) });
    assert.equal(typeof vl, "string");
    assert.ok(vl.length > 0);
  });
});
