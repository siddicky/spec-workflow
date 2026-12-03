import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const recorder = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);

test("commit binding refuses a workspace marker with a numeric id", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(testDir, "guard-marker-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const specs = path.join(repo, ".claude", "specs");
  const knownIssues = path.join(specs, "demo.known-issues.md");
  const baseline = "| KI-1 | example | open |\n";
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(
    path.join(root, ".spec-workspace.json"),
    JSON.stringify({ id: 17, repos: { api: "repo" } }),
  );
  fs.writeFileSync(path.join(specs, "demo.md"), "# Demo\n> Status: APPROVED by user\n");
  fs.writeFileSync(knownIssues, baseline);

  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[key];
  const git = (...args) => execFileSync("git", [
    "-c", "commit.gpgsign=false",
    "-c", "core.hooksPath=/dev/null",
    "-c", "user.name=Guard Test",
    "-c", "user.email=guard@example.test",
    ...args,
  ], { cwd: repo, env, encoding: "utf8" }).trim();
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "fixture");
  const head = git("rev-parse", "HEAD");

  const run = spawnSync(process.execPath, [
    recorder, specs, "demo", "KI-1", path.join(specs, "missing-model"),
    "--commit", `api=${head}`,
  ], { cwd: root, env, encoding: "utf8" });

  assert.equal(run.status, 3, run.stderr);
  assert.match(run.stderr, /guard-record: refused: .*\.spec-workspace\.json: "id" must be a non-empty string/);
  assert.deepEqual(fs.readdirSync(specs).sort(), ["demo.known-issues.md", "demo.md"]);
  assert.equal(fs.readFileSync(knownIssues, "utf8"), baseline);
});
