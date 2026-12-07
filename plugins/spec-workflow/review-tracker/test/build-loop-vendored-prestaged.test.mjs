import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { commitWork } from "../bin/lane-iter.mjs";

test("a lane commit leaves out a pre-staged file under an unvendored node_modules", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "rt-vendored-prestaged-"));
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
  write("server/node_modules/a/index.js");
  git("add", "--", "server/node_modules/a/index.js");
  git("-c", "commit.gpgsign=false", "commit", "-qm", "base");

  const excluded = "web/node_modules/c/index.js";
  write("server/node_modules/b/index.js");
  write("src/x.txt");
  write(excluded);
  git("add", "--", excluded);

  assert.equal(commitWork(repo, "lane", 1), true);
  const files = git("ls-tree", "-r", "--name-only", "HEAD").trim().split("\n");
  assert.ok(files.includes("server/node_modules/b/index.js"));
  assert.ok(files.includes("src/x.txt"));
  assert.ok(!files.includes(excluded), `${excluded} was included in the lane commit`);
});
