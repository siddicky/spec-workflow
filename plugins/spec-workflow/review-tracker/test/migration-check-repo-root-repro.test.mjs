import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../bin/migration-check.mjs", import.meta.url));
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_SYSTEM: os.devNull,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

test("a component directory cannot substitute its enclosing repository", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "migration-repo-root-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const component = path.join(repo, "component");

  function git(...args) {
    const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
  }

  function check(location) {
    return spawnSync(process.execPath, [
      script, "--repo", location, "--dir", "db", "--base", "main",
    ], { encoding: "utf8", env });
  }

  git("init", "-q", "-b", "main");
  fs.mkdirSync(path.join(repo, "db"));
  fs.writeFileSync(path.join(repo, "db", "0001_init.sql"), "-- init\n");
  fs.mkdirSync(component);
  fs.writeFileSync(path.join(component, "README.md"), "Component\n");
  git("add", "db", "component");
  git("commit", "-qm", "Initial files");

  const control = check(repo);
  assert.equal(control.status, 0, control.stdout + control.stderr);

  const result = check(component);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /--repo/);
  assert.ok(result.stdout.includes(component), result.stdout);
  assert.doesNotMatch(result.stdout, /no clash/);
});
