import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL(
  "../../skills/spec-guard/scripts/guard-maintain.mjs", import.meta.url,
));

test("resync preserves the exact value of an unrelated metadata ID", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "guard-maintain-metadata-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const model = path.join(repo, ".claude/specs/demo.guards/KI-1");
  fs.mkdirSync(model, { recursive: true });

  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.com",
  };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[key];
  const git = (...args) => {
    const run = spawnSync("git", ["-c", "commit.gpgsign=false",
      "-c", "core.hooksPath=/dev/null", ...args], { cwd: repo, env, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };

  git("init", "-q", "--object-format=sha1");
  fs.writeFileSync(path.join(repo, "a.js"), "function f() {}\n");
  git("add", "a.js");
  git("commit", "-qm", "initial");
  const synced = git("rev-parse", "HEAD");
  git("commit", "--allow-empty", "-qm", "advance HEAD");
  const head = git("rev-parse", "HEAD");

  const file = path.join(model, "Coverage.json");
  fs.writeFileSync(file, `{
    "schema_version": 1,
    "repos": {"repo": {"synced": "${synced}"}},
    "items": [{"repo": "repo", "path": "a.js", "symbol": "f", "definition": "^function f", "lines": [1, 1]}],
    "metadata": {"id": 9007199254740993}
  }\n`);

  const result = spawnSync(process.execPath, [cli, "resync", model], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const stored = fs.readFileSync(file, "utf8");
  assert.equal(JSON.parse(stored).repos.repo.synced, head);
  assert.match(stored, /"id"\s*:\s*9007199254740993\s*}/);
});
