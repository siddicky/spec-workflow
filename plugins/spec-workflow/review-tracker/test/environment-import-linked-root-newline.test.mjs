import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import cp from "node:child_process";
import { importEnvironment } from "../bin/import-environment.mjs";

test("a newline in the main checkout path never redirects an import to the linked worktree", (t) => {
  const linked = "/fixture/linked";
  const main = "/fixture/main\ncheckout";
  const source = "/fixture/source";
  const destinations = [];

  t.mock.method(cp, "spawnSync", (_command, [_flag, dir, op, ...args], options) => {
    let status = 0;
    let output = "";
    if (op === "rev-parse") {
      const common = `${dir === linked ? main : dir}/.git`;
      const gitDir = dir === linked ? `${common}/worktrees/linked` : common;
      output = `${gitDir}\n${common}\n`;
    } else if (op === "symbolic-ref") {
      const branch = dir === linked ? "linked" : "main";
      output = `${args.includes("--short") ? branch : `refs/heads/${branch}`}\n`;
    } else if (op === "rev-list") {
      output = `${"a".repeat(40)}\n`;
    } else if (op !== "check-ignore") {
      status = 1;
    }
    return { status, stdout: options.encoding ? output : Buffer.from(output) };
  });

  t.mock.method(fs, "realpathSync", (file) => file);
  t.mock.method(fs, "existsSync", () => false);
  t.mock.method(fs, "lstatSync", (file) => {
    if (file === `${source}/.spec-ralph`) {
      return { isDirectory: () => true, isSymbolicLink: () => false };
    }
    if (file === `${source}/.spec-ralph/environment.json`) {
      return { isFile: () => true, isSymbolicLink: () => false };
    }
    throw Object.assign(new Error(`No such file: ${file}`), { code: "ENOENT" });
  });
  t.mock.method(fs, "readFileSync", () => Buffer.from('{"base_branch":"main"}'));
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "writeFileSync", () => {});
  t.mock.method(fs, "linkSync", (_temp, destination) => destinations.push(destination));
  t.mock.method(fs, "unlinkSync", () => {});

  const sink = { write() {} };
  const code = importEnvironment({
    argv: [linked, "--from", source],
    stdout: sink,
    stderr: sink,
    env: { REVIEW_TRACKER_STATE_DIR: "/fixture/state" },
  });

  assert.ok(code === 0 || code === 1, `unexpected exit code ${code}`);
  assert.deepEqual(destinations, code === 1 ? [] : [`${main}/.spec-ralph/environment.json`]);
});
