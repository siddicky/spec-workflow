import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { commitWork } from "../bin/lane-iter.mjs";

test("the lane excludes an unvendored nested node_modules after a directory name containing a newline", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "rt-vendored-linebreak-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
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

  const tracked = "server/node_modules/a/index.js";
  write(tracked);
  git("add", "--", tracked);
  git("-c", "commit.gpgsign=false", "commit", "-qm", "base");

  const wanted = "server/node_modules/b/index.js";
  const excluded = "server/node_modules/a\nb/node_modules/c/index.js";
  write(wanted);
  write(excluded);

  assert.equal(commitWork(repo, "lane", 1), true);
  const files = git("ls-tree", "-r", "-z", "--name-only", "HEAD").split("\0");
  assert.ok(files.includes(wanted), "the lane committed the vendored addition");
  assert.ok(!files.includes(excluded), "the lane excluded the unvendored nested addition");
});
