import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import cp from "node:child_process";
import { importEnvironment } from "../bin/import-environment.mjs";

test("an I/O error removing the staging file refuses import", (t) => {
  const target = "/fixture/target";
  const source = "/fixture/source";
  const sourceDir = `${source}/.spec-ralph`;
  const targetRecipe = `${target}/.spec-ralph/environment.json`;
  const files = new Map();
  const failure = (code) => Object.assign(new Error(code), { code });

  t.mock.method(fs.realpathSync, "native", (file) => file);
  t.mock.method(fs, "existsSync", () => false);
  t.mock.method(fs, "lstatSync", (file) => {
    if (file === sourceDir) return { isDirectory: () => true, isSymbolicLink: () => false };
    if (file === `${sourceDir}/environment.json`) return { isFile: () => true, isSymbolicLink: () => false };
    throw failure("ENOENT");
  });
  t.mock.method(fs, "readFileSync", () => Buffer.from('{"base_branch":"main"}'));
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "rmdirSync", () => {});
  t.mock.method(fs, "writeFileSync", (file, bytes) => files.set(file, bytes));
  t.mock.method(fs, "linkSync", (from, to) => files.set(to, files.get(from)));

  let injected = false;
  t.mock.method(fs, "unlinkSync", (file) => {
    if (!injected && file !== targetRecipe && files.has(file)) {
      injected = true;
      throw failure("EIO");
    }
    files.delete(file);
  });
  t.mock.method(cp, "spawnSync", (_command, [, dir, op, ...args]) => {
    const result = (status, stdout = "") => ({ status, stdout: Buffer.from(stdout) });
    if (op === "rev-parse") return result(0, `${dir}/.git\n`);
    if (op === "ls-files") return result(1);
    if (op === "symbolic-ref") return result(0, args.includes("--short") ? "feature\n" : "refs/heads/feature\n");
    if (op === "rev-list") return result(0, `${"a".repeat(40)}\n`);
    if (op === "check-ignore") return result(0);
    throw new Error(`unexpected Git command ${op}`);
  });

  let stderr = "";
  const code = importEnvironment({
    argv: [target, "--from", source],
    env: { REVIEW_TRACKER_STATE_DIR: "/fixture/state" },
    stdout: { write() {} },
    stderr: { write(chunk) { stderr += chunk; } },
  });

  assert.equal(injected, true);
  assert.equal(code, 1, `exit ${code}, files: ${[...files.keys()].join(", ")}`);
  assert.match(stderr, /EIO/);
  assert.equal(files.has(targetRecipe), false);
});
