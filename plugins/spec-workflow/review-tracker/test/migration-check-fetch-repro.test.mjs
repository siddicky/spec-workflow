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

test("fetch refreshes origin/main and preserves the previous FETCH_HEAD", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "migration-fetch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const origin = path.join(root, "origin");
  const work = path.join(root, "work");

  function git(repo, ...args) {
    const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }

  function commit(name) {
    fs.writeFileSync(path.join(origin, "db", name), `${name}\n`);
    git(origin, "add", "--", `db/${name}`);
    git(origin, "commit", "-qm", name);
  }

  git(root, "init", "-q", "-b", "main", origin);
  fs.mkdirSync(path.join(origin, "db"));
  commit("0001_init.sql");
  git(origin, "checkout", "-qb", "release");
  commit("0002_release.sql");
  git(origin, "checkout", "-q", "main");
  git(root, "clone", "-q", origin, work);
  git(work, "fetch", "-q", "origin", "release");
  const fetchHead = path.join(work, ".git", "FETCH_HEAD");
  const previous = fs.readFileSync(fetchHead);
  commit("0003_main.sql");

  const result = spawnSync(process.execPath,
    [script, "--repo", work, "--dir", "db", "--base", "main", "--fetch"],
    { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(git(work, "rev-parse", "refs/remotes/origin/main"), git(origin, "rev-parse", "main"));
  assert.deepEqual(fs.readFileSync(fetchHead), previous);
});
