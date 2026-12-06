import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { commitWork } from "../bin/lane-iter.mjs";

function fixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "rt-vendored-removed-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  const git = (...args) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  const write = (name) => {
    const file = path.join(repo, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "fixture\n");
  };

  git("init", "-q", "-b", "lane");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@localhost");
  git("config", "core.excludesFile", path.join(repo, "no-excludes"));
  git("config", "core.hooksPath", path.join(repo, "no-hooks"));
  write("server/node_modules/a/index.js");
  write("retired/node_modules/old/index.js");
  git("add", "-A");
  git("-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");

  function commitAndList() {
    assert.equal(commitWork(repo, "lane", 1), true);
    assert.notEqual(git("rev-parse", "HEAD"), base);
    return git("ls-tree", "-r", "--name-only", "HEAD").split("\n");
  }

  return { repo, git, write, commitAndList };
}

test("P-9.1 a vendored addition is committed when another vendored directory is removed", (t) => {
  const { repo, git, write, commitAndList } = fixture(t);
  git("rm", "-r", "--", "retired");
  fs.rmSync(path.join(repo, "retired"), { recursive: true, force: true });
  write("server/node_modules/b/index.js");
  write("src/x.txt");

  const files = commitAndList();
  assert.ok(files.includes("server/node_modules/b/index.js"));
  assert.ok(files.includes("src/x.txt"));
  assert.ok(!files.includes("retired/node_modules/old/index.js"));
});

test("P-9.2 an unvendored addition stays out of a mixed commit", (t) => {
  const { write, commitAndList } = fixture(t);
  write("server/node_modules/b/index.js");
  write("src/x.txt");
  write("web/node_modules/c/index.js");

  const files = commitAndList();
  assert.ok(files.includes("src/x.txt"));
  assert.ok(!files.includes("web/node_modules/c/index.js"));
});

test("P-9.3 a vendored addition is committed on its own", (t) => {
  const { write, commitAndList } = fixture(t);
  write("server/node_modules/d/index.js");

  assert.ok(commitAndList().includes("server/node_modules/d/index.js"));
});
