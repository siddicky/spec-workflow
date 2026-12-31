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

for (const [onBase, onFeature] of [
  ["7_a.sql", "7_b.sql"],
  ["00420_a.sql", "420_b.sql"],
]) {
  test(`root migrations clash for ${onBase} and ${onFeature}`, (t) => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "migration-root-"));
    t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

    function git(...args) {
      const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env });
      assert.equal(result.status, 0, result.stderr);
    }

    function commit(name) {
      fs.writeFileSync(path.join(repo, name), `${name}\n`);
      git("add", "--", name);
      git("commit", "-qm", name);
    }

    git("init", "-q", "-b", "main");
    commit("README.md");
    git("branch", "feature");
    commit(onBase);
    git("checkout", "-q", "feature");
    commit(onFeature);

    const result = spawnSync(process.execPath,
      [script, "--repo", repo, "--dir", ".", "--base", "main"], { encoding: "utf8", env });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok(result.stdout.split("\n").some((line) =>
      [onBase, onFeature, "main"].every((part) => line.includes(part))));
  });
}
