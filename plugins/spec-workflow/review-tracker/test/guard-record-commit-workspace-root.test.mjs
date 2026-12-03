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

test("an alias targeting a subdirectory without its own repository is refused", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-workspace-root-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const specs = path.join(repo, ".claude", "specs");
  fs.mkdirSync(specs, { recursive: true });
  fs.mkdirSync(path.join(repo, "src"));
  fs.writeFileSync(path.join(repo, "src", "app.txt"), "fixture\n");
  fs.writeFileSync(path.join(root, ".spec-workspace.json"), '{"repos":{"nested":"repo/src"}}\n');
  fs.writeFileSync(path.join(specs, "demo.md"), "# Demo\n> Status: APPROVED by user\n");
  const knownIssues = path.join(specs, "demo.known-issues.md");
  const baseline = "| KI-1 | example | open |\n";
  fs.writeFileSync(knownIssues, baseline);

  const git = (...args) => execFileSync("git", [
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null",
    "-c", "user.name=Guard Test", "-c", "user.email=guard@example.test",
    ...args,
  ], { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "fixture");
  const head = git("rev-parse", "HEAD");

  const run = spawnSync(process.execPath, [
    recorder, specs, "demo", "KI-1", path.join(specs, "missing-model"),
    "--commit", `nested=${head}`,
  ], { cwd: root, encoding: "utf8" });
  assert.equal(run.status, 3, run.stderr);
  assert.deepEqual(fs.readdirSync(specs).sort(), ["demo.known-issues.md", "demo.md"]);
  assert.equal(fs.readFileSync(knownIssues, "utf8"), baseline);
});
