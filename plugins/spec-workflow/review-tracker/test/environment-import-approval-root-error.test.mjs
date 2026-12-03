import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import cp from "node:child_process";
import { importEnvironment } from "../bin/import-environment.mjs";

test("a fatal Git error during approval lookup cannot produce a successful import", (t) => {
  const target = "/fixture/target";
  const source = "/fixture/source";
  const sourceDir = `${source}/.spec-ralph`;
  let rootQueries = 0;
  let failedQuery = false;
  let installed = false;
  let stderr = "";

  t.mock.method(fs.realpathSync, "native", (file) => file);
  t.mock.method(fs, "existsSync", () => false);
  t.mock.method(fs, "lstatSync", (file) => {
    if (file === sourceDir) {
      return { isDirectory: () => true, isSymbolicLink: () => false };
    }
    if (file === `${sourceDir}/environment.json`) {
      return { isFile: () => true, isSymbolicLink: () => false };
    }
    throw Object.assign(new Error("missing"), { code: "ENOENT" });
  });
  t.mock.method(fs, "readFileSync", () => Buffer.from('{"base_branch":"main"}'));
  for (const name of ["mkdirSync", "writeFileSync", "unlinkSync"]) {
    t.mock.method(fs, name, () => {});
  }
  t.mock.method(fs, "linkSync", () => { installed = true; });

  const result = (status, out = "", err = "") => ({
    status,
    stdout: Buffer.from(out),
    stderr: Buffer.from(err),
  });
  t.mock.method(cp, "spawnSync", (_command, [, repo, op, ...args]) => {
    if (op === "rev-parse") {
      if (repo === target && args.includes("--git-dir") && ++rootQueries === 3) {
        failedQuery = true;
        return result(128, "", "fatal: simulated approval root failure\n");
      }
      return result(0, `${repo}/.git\n`);
    }
    if (op === "ls-files") return result(1);
    if (op === "symbolic-ref") {
      return result(0, args.includes("--short") ? "feature\n" : "refs/heads/feature\n");
    }
    if (op === "rev-list") return result(0, `${"a".repeat(40)}\n`);
    if (op === "check-ignore") return result(0);
    throw new Error(`unexpected Git command ${op}`);
  });

  const code = importEnvironment({
    argv: [target, "--from", source],
    env: { REVIEW_TRACKER_STATE_DIR: "/fixture/state" },
    stdout: { write() {} },
    stderr: { write(chunk) { stderr += chunk; } },
  });

  if (failedQuery) {
    assert.deepEqual({ code, installed }, { code: 1, installed: false });
    assert.match(stderr, /fatal: simulated approval root failure/);
  } else {
    assert.deepEqual({ code, installed }, { code: 0, installed: true });
  }
});
