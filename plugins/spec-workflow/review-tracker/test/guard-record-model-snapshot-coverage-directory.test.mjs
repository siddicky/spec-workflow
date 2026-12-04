import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const recorder = fileURLToPath(new URL(
  "../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url,
));
const fixture = fileURLToPath(new URL("./fixtures/tlc/checkout/", import.meta.url));

test("an unreadable Coverage.json directory produces a blocked attempt", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-directory-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const repo = path.join(root, "repo");
  const specs = path.join(repo, ".claude", "specs");
  const model = path.join(root, "model");
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(repo, "a.js"), "function f() { return 1; }\n");
  fs.writeFileSync(path.join(specs, "demo.md"),
    "# Spec: demo\n> Status: APPROVED by user on 2026-12-01\n");
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"),
    "# Known issues\n\n| KI | Trigger | Status |\n|---|---|---|\n| KI-1 | a retry | open |\n");

  const env = { ...process.env, TMPDIR: root, TLC_CMD: "false" };
  for (const name of [
    "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE",
    "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER",
  ]) delete env[name];
  const git = (...args) => {
    const result = spawnSync("git", [
      "-c", "user.name=Test", "-c", "user.email=test@example.com",
      "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
    ], { cwd: repo, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  git("add", "--all");
  git("commit", "-qm", "fixture");
  const tracker = path.join(root, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement", slug: "demo", status: "closed", outcome: "complete",
    repo, final_head: git("rev-parse", "HEAD"),
  }));

  fs.cpSync(fixture, model, { recursive: true });
  const coverage = path.join(model, "Coverage.json");
  fs.rmSync(coverage, { recursive: true, force: true });
  fs.mkdirSync(coverage);

  const run = spawnSync(process.execPath, [
    recorder, specs, "demo", "KI-1", model, tracker, "--check",
  ], { env, encoding: "utf8" });
  assert.equal(run.status, 2, run.stderr);
  const evidence = path.join(specs, "demo.guards.evidence", "KI-1");
  const [attempt] = fs.readdirSync(evidence);
  const result = JSON.parse(fs.readFileSync(path.join(evidence, attempt, "result.json"), "utf8"));
  assert.equal(result.outcome, "blocked");
  assert.equal(result.reason, "Coverage.json cannot be read: EISDIR");
});
