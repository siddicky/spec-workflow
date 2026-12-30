import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  NO_TEST_RUN_HOOK,
  NO_TEST_RUN_HOOK_NODE,
  blockedReason,
} from "../companions/_shared/no-test-run.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../..");
const HOOK_SH = path.join(HERE, "../companions/_shared/no-test-run.sh");
const HOOK_MJS = path.join(HERE, "../companions/_shared/no-test-run.mjs");
const TEST_REL = "plugins/spec-workflow/review-tracker/test";

const runHook = (command, cwd = REPO_ROOT) =>
  spawnSync("/bin/sh", [HOOK_SH, process.execPath, HOOK_MJS], {
    input: JSON.stringify({ tool_name: "Bash", cwd, tool_input: { command } }),
    encoding: "utf8",
  });

describe("no-test-run PreToolUse hook", () => {
  test("exports hook command using prefilter and bare Node fallback", () => {
    assert.match(NO_TEST_RUN_HOOK, /no-test-run\.sh/);
    assert.match(NO_TEST_RUN_HOOK, /no-test-run\.mjs/);
    assert.ok(!/no-test-run\.sh/.test(NO_TEST_RUN_HOOK_NODE));
  });

  test("blockedReason blocks bare suite runs, globs, directories, missing files, >half dir, and substitutions", () => {
    const allFiles = fs
      .readdirSync(HERE)
      .filter((n) => n.endsWith(".test.mjs"))
      .sort()
      .map((n) => `${TEST_REL}/${n}`);
    assert.ok(allFiles.length >= 12);
    const overHalf = allFiles.slice(0, Math.floor(allFiles.length / 2) + 1);

    const blocked = [
      `zsh ${TEST_REL}/run-all.sh`,
      `${TEST_REL}/run-all.sh *.test.mjs`,
      `zsh ${TEST_REL}/run-all.sh $(ls)`,
      "node --test",
      `node --test ${TEST_REL}`,
      `node --test ${TEST_REL}/*.test.mjs`,
      `node --test ${overHalf.join(" ")}`,
      "node --test README.md",
      "bash -c 'node --test'",
    ];

    for (const cmd of blocked) {
      const reason = blockedReason(cmd, REPO_ROOT);
      assert.ok(reason, `expected blockedReason to refuse: ${cmd}`);
    }
  });

  test("blockedReason allows explicit named test files, run-all.sh with named files, and ordinary commands", () => {
    const allowed = [
      `node --test ${TEST_REL}/workspace.test.mjs`,
      `zsh ${TEST_REL}/run-all.sh workspace.test.mjs`,
      `zsh ${TEST_REL}/run-all.sh ${TEST_REL}/workspace.test.mjs check-delta.test.mjs`,
      `node --test ${TEST_REL}/workspace.test.mjs 2>&1`,
      `node --test ${TEST_REL}/fixtures/no-test-run/sample.test.ts`,
      "git status",
      "echo run-all.sh",
    ];

    for (const cmd of allowed) {
      const reason = blockedReason(cmd, REPO_ROOT);
      assert.equal(reason, null, `expected blockedReason to allow: ${cmd} (got: ${reason})`);
    }
  });

  test("prefilter + Node hook exits 0 for allowed commands and 2 for blocked commands", () => {
    for (const cmd of [
      "git status",
      `node --test ${TEST_REL}/workspace.test.mjs`,
      `zsh ${TEST_REL}/run-all.sh workspace.test.mjs`,
    ]) {
      const res = runHook(cmd);
      assert.equal(res.status, 0, `expected exit 0 for "${cmd}", stderr: ${res.stderr}`);
    }

    for (const cmd of [`zsh ${TEST_REL}/run-all.sh`, "node --test"]) {
      const res = runHook(cmd);
      assert.equal(res.status, 2, `expected exit 2 for "${cmd}", stderr: ${res.stderr}`);
      assert.match(res.stderr, /Blocked by the operator's rule/);
    }
  });
});
