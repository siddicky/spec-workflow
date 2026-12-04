import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
import { importEnvironment } from "../bin/import-environment.mjs";

test("a failed recipe staging create preserves another writer's file", (t) => {
  const target = "/fixture/target";
  const source = "/fixture/source";
  const targetDir = `${target}/.spec-ralph`;
  const sourceDir = `${source}/.spec-ralph`;
  const directories = new Set();
  const failure = (code) => Object.assign(new Error(code), { code });
  const directoryStat = { isDirectory: () => true, isSymbolicLink: () => false };

  t.mock.method(fs.realpathSync, "native", (file) => file);
  t.mock.method(fs, "existsSync", (file) => directories.has(file));
  t.mock.method(fs, "lstatSync", (file) => {
    if (file === sourceDir || directories.has(file)) return directoryStat;
    if (file === `${sourceDir}/environment.json`) {
      return { isFile: () => true, isSymbolicLink: () => false, nlink: 1 };
    }
    throw failure("ENOENT");
  });
  t.mock.method(fs, "readFileSync", () => Buffer.from('{"base_branch":"main"}'));

  let otherWriterCreatedDirectory = false;
  t.mock.method(fs, "mkdirSync", (file, options) => {
    assert.equal(file, targetDir);
    directories.add(file);
    otherWriterCreatedDirectory = true;
    if (!options?.recursive) throw failure("EEXIST");
    return undefined;
  });
  const files = new Map();
  t.mock.method(fs, "writeFileSync", (file) => {
    // this run's exclusive create was interrupted before creating anything; another writer installs a file at that name
    files.set(file, "other writer");
    throw failure("EINTR");
  });
  t.mock.method(fs, "unlinkSync", (file) => { if (!files.delete(file)) throw failure("ENOENT"); });
  t.mock.method(fs, "rmdirSync", (file) => {
    if (!directories.delete(file)) throw failure("ENOENT");
  });

  t.mock.method(cp, "spawnSync", (_command, [, dir, op, ...args]) => {
    const result = (status, stdout = "") => ({ status, stdout: Buffer.from(stdout) });
    if (op === "rev-parse") return result(0, `${dir}/.git\n`);
    if (op === "ls-files") return result(1);
    if (op === "symbolic-ref") {
      return result(0, args.includes("--short") ? "feature\n" : "refs/heads/feature\n");
    }
    if (op === "rev-list") return result(0, `${"a".repeat(40)}\n`);
    if (op === "check-ignore") return result(0);
    throw new Error(`unexpected Git command ${op}`);
  });

  const sink = { write() {} };
  const code = importEnvironment({
    argv: [target, "--from", source],
    env: { REVIEW_TRACKER_STATE_DIR: "/fixture/state" },
    stdout: sink,
    stderr: sink,
  });

  assert.equal(code, 1);
  assert.equal(otherWriterCreatedDirectory, true);
  assert.deepEqual([...files.values()], ["other writer"], "the other writer's staging file must survive");
});
