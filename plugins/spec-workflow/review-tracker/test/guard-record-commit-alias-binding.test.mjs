import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const recorder = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);

test("an accepted workspace alias is preserved in the commit binding", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-alias-binding-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const specs = path.join(repo, ".claude", "specs");
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(root, ".spec-workspace.json"), '{"repos":{"__proto__":"repo"}}\n');
  fs.writeFileSync(path.join(specs, "demo.md"), "# Demo\n> Status: APPROVED by user\n");
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), "| KI-1 | example | open |\n");

  const git = (...args) => execFileSync("git", [
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null",
    "-c", "user.name=Guard Test", "-c", "user.email=guard@example.test",
    ...args,
  ], { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "fixture");
  const head = git("rev-parse", "HEAD");

  // A missing model gives a recorded blocked attempt without running TLC.
  const run = spawnSync(process.execPath, [
    recorder, specs, "demo", "KI-1", path.join(specs, "missing-model"),
    "--commit", `__proto__=${head}`,
  ], { cwd: root, encoding: "utf8" });
  assert.equal(run.status, 2, run.stderr);
  const evidence = path.join(specs, "demo.guards.evidence", "KI-1");
  const attempts = fs.readdirSync(evidence);
  assert.equal(attempts.length, 1);
  const result = JSON.parse(fs.readFileSync(path.join(evidence, attempts[0], "result.json"), "utf8"));
  assert.equal(result.bound_by, "commit");
  assert.deepEqual(result.repos.map((member) => [member.alias, member.path, member.build_head]), [
    ["__proto__", repo, head],
  ]);
});
