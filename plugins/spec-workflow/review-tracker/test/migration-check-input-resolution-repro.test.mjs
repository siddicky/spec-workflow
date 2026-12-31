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

function git(repo, ...args) {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commit(repo, file) {
  fs.mkdirSync(path.join(repo, "db"), { recursive: true });
  fs.writeFileSync(path.join(repo, "db", file), `${file}\n`);
  git(repo, "add", "--", `db/${file}`);
  git(repo, "commit", "-qm", file);
}

test("P-9.3 the migration check uses the supplied repo, branches and folders", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "migration-inputs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const origin = path.join(root, "origin");
  const work = path.join(root, "work");
  git(root, "init", "-qb", "main", origin);
  commit(origin, "0001_init.sql");
  git(root, "clone", "-q", origin, work);
  assert.equal(git(work, "symbolic-ref", "refs/remotes/origin/HEAD"), "refs/remotes/origin/main");

  git(work, "checkout", "-qb", "feature");
  commit(work, "0042_feature.sql");
  commit(origin, "0042_main.sql");
  git(work, "fetch", "-q", "origin");

  function check(args, overrides = {}) {
    return spawnSync(process.execPath, [script, "--repo", work, ...args], {
      encoding: "utf8",
      env: { ...env, ...overrides },
    });
  }

  const baseArgs = ["--dir", "db", "--base", "main"];
  for (const [name, args, reason] of [
    ["HEAD is not a base branch", ["--dir", "db", "--base", "HEAD"], /branch|base/i],
    ["HEAD is not a comparison branch", [...baseArgs, "--branch", "HEAD"], /branch/i],
    ["an empty folder is invalid", [...baseArgs, "--dir", ""], /--dir|folder|directory/i],
  ]) {
    await t.test(`P-9.3 ${name}`, () => {
      const result = check([...args, "--head", "main"]);
      assert.equal(result.status, 2, result.stdout + result.stderr);
      assert.match(result.stdout, reason);
      assert.doesNotMatch(result.stdout, /no clash/);
    });
  }

  await t.test("P-9.3 the explicit repo controls which commits are read", () => {
    const control = check(baseArgs);
    assert.equal(control.status, 1, control.stdout + control.stderr);

    const result = check(baseArgs, { GIT_DIR: path.join(origin, ".git") });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /0042_feature\.sql.*0042_main\.sql/);
  });
});
