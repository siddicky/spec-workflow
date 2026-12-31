import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../bin/migration-check.mjs", import.meta.url));
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_SYSTEM: os.devNull,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
delete env.GIT_DIR;
delete env.GIT_WORK_TREE;
delete env.GIT_COMMON_DIR;
delete env.GIT_INDEX_FILE;

const setupEnv = {
  ...env,
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
};

function git(repo, ...args) {
  const result = spawnSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    env: setupEnv,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commit(repo, file) {
  fs.mkdirSync(path.join(repo, "db"), { recursive: true });
  fs.writeFileSync(path.join(repo, "db", file), `${file}\n`);
  git(repo, "add", "--", `db/${file}`);
  git(repo, "commit", "-qm", file);
}

test("P-9.5 migration fetch preserves the HEAD reflog when maintenance is due", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "migration-maintenance-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const origin = path.join(root, "origin");
  const work = path.join(root, "work");

  git(root, "init", "-qb", "main", origin);
  commit(origin, "0001_init.sql");
  git(root, "clone", "-q", origin, work);
  git(work, "repack", "-adq");
  git(work, "checkout", "-qb", "feature");
  commit(work, "0002_feature.sql");
  git(work, "repack", "-dq");
  const packs = fs.readdirSync(path.join(work, ".git", "objects", "pack"));
  assert.ok(packs.filter((file) => file.endsWith(".pack")).length > 1);

  fs.writeFileSync(path.join(work, "db", "0001_init.sql"), "edited\n");
  fs.writeFileSync(path.join(work, "notes.txt"), "untracked\n");
  commit(origin, "0003_main.sql");

  git(work, "config", "maintenance.strategy", "gc");
  git(work, "config", "maintenance.autoDetach", "false");
  git(work, "config", "gc.autoDetach", "false");
  git(work, "config", "gc.autoPackLimit", "1");
  git(work, "config", "gc.reflogExpire", "2001-01-01T00:00:00Z");

  const reflog = () => git(work, "reflog", "show", "--format=%H %gs", "HEAD");
  const before = reflog();
  assert.match(before, /0002_feature\.sql/);

  const result = spawnSync(process.execPath, [
    script, "--repo", work, "--dir", "db", "--base", "main", "--fetch",
  ], { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(git(work, "rev-parse", "refs/remotes/origin/main"), git(origin, "rev-parse", "main"));
  assert.equal(reflog(), before);
});
