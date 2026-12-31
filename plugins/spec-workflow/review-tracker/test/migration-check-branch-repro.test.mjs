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

test("branch options resolve branches even when a tag shares the name", async (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "migration-branch-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  function git(...args) {
    const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
  }

  function commit(name) {
    fs.writeFileSync(path.join(repo, "db", name), `${name}\n`);
    git("add", "--", `db/${name}`);
    git("commit", "-qm", name);
  }

  function check(...args) {
    return spawnSync(process.execPath, [script, "--repo", repo, "--dir", "db", ...args],
      { encoding: "utf8", env });
  }

  git("init", "-q", "-b", "main");
  fs.mkdirSync(path.join(repo, "db"));
  commit("0001_init.sql");
  git("tag", "release");
  git("checkout", "-qb", "feature");
  commit("0042_b.sql");

  for (const args of [["--base", "main", "--branch", "release"], ["--base", "release"]]) {
    await t.test(`rejects the missing branch in ${args.join(" ")}`, () => {
      const result = check(...args);
      assert.equal(result.status, 2, result.stdout + result.stderr);
      assert.match(result.stdout, /release/);
      assert.doesNotMatch(result.stdout, /no clash/);
    });
  }

  git("checkout", "-qb", "release", "main");
  commit("0042_a.sql");
  git("checkout", "-q", "feature");
  await t.test("compares the local release branch when it exists", () => {
    const result = check("--base", "main", "--branch", "release");
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok(result.stdout.split("\n").some((line) =>
      ["0042_a.sql", "0042_b.sql", "release"].every((part) => line.includes(part))));
  });
});
