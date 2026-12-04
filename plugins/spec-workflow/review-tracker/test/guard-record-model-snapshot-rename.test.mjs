import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const recorder = fileURLToPath(new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("./fixtures/tlc/checkout/", import.meta.url));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("a covered snapshot retains its approval when the live directory moves", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-snapshot-rename-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const specs = path.join(repo, ".claude", "specs");
  const model = path.join(root, "model");
  const moved = path.join(root, "moved");
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(repo, "a.js"), "function f() {\n  return 1;\n}\n");
  fs.writeFileSync(path.join(specs, "demo.md"), "# Spec: demo\n> Status: APPROVED by user on 2026-12-01\n");
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"),
    "# Known issues\n\n| KI | Trigger | Status |\n|---|---|---|\n| KI-1 | a retry | open |\n");

  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER"]) {
    delete env[name];
  }
  const git = (...args) => {
    const result = spawnSync("git", [
      "-c", "user.name=Test", "-c", "user.email=test@example.com",
      "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
    ], { cwd: repo, encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  git("add", "--all");
  git("commit", "-qm", "fixture");
  const head = git("rev-parse", "HEAD");

  const tracker = path.join(root, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: head,
  }));
  fs.cpSync(fixture, model, { recursive: true });
  fs.writeFileSync(path.join(model, "Coverage.json"), JSON.stringify({
    schema_version: 1,
    repos: { repo: { synced: head } },
    items: [{ repo: "repo", path: "a.js", symbol: "f", definition: "^function f\\(", lines: [1, 3] }],
  }));

  const propertyHash = sha(fs.readFileSync(path.join(model, "Property.md")));
  const approval = sha(JSON.stringify({
    property: propertyHash,
    rules: [["AtMostOneCharge", sha("AtMostOneCharge == charges <= 1")]],
  }));
  const listing = fs.readdirSync(model).sort().map((name) => ({
    path: name, sha256: sha(fs.readFileSync(path.join(model, name))),
  }));
  const preload = path.join(root, "move-model.mjs");
  fs.writeFileSync(preload, `
    import fs from "node:fs";
    globalThis[Symbol.for("spec-guard.record.step")] = (name) => {
      if (name === "after-model-snapshot") {
        fs.renameSync(${JSON.stringify(model)}, ${JSON.stringify(moved)});
      }
    };
  `);

  const run = spawnSync(process.execPath, [
    "--import", preload, recorder, specs, "demo", "KI-1", model, tracker,
    "--approve-property", approval,
  ], { encoding: "utf8", env: { ...env, TLC_CMD: "false", TMPDIR: root } });
  assert.equal(run.status, 2, run.stderr);
  assert.ok(fs.existsSync(path.join(moved, "Property.md")), "the snapshot hook moved the live model");
  const evidence = path.join(specs, "demo.guards.evidence", "KI-1");
  const [attempt] = fs.readdirSync(evidence);
  const result = JSON.parse(fs.readFileSync(path.join(evidence, attempt, "result.json"), "utf8"));
  assert.equal(result.outcome, "blocked");
  assert.equal(result.model_digest, sha(JSON.stringify(listing)));
  assert.equal(result.property?.sha256, propertyHash, "the property comes from the same snapshot as the digest");
  assert.equal(result.property_approval?.token, approval);
});
