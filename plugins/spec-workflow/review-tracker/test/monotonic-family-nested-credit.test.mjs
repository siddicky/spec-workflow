import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { nestedLeafPasses } from "./monotonic-pins.mjs";

const here = (file) => fileURLToPath(new URL(file, import.meta.url));

const fileOnlyPoint = [
  "# Subtest: /repo/test/repro-handover.test.mjs",
  "ok 1 - /repo/test/repro-handover.test.mjs",
  "  ---",
  "  duration_ms: 39.4",
  "  type: 'test'",
  "  ...",
  "1..1",
  "# tests 1",
  "# pass 1",
  "# fail 0",
];

test("nested passing leaves are credited, parents, skipped and TODO tests are not", () => {
  const tap = [
    "TAP version 13",
    "# ▶ outer",
    "#   ✔ inner a (0.186083ms)",
    "#   ✔ inner b (0.027042ms)",
    "# ✔ outer (0.530375ms)",
    "# ﹣ skipped (0.017917ms) \\# SKIP",
    "# ✔ todo (0.030667ms) \\# TODO",
    "# ✔ P-23.5 node --test with a name pattern that matches no test fails (0.045917ms)",
    "# ℹ tests 6",
    "# ℹ pass 4",
    "# ℹ fail 0",
    ...fileOnlyPoint,
  ].join("\n");
  assert.deepEqual(nestedLeafPasses(tap), [
    "inner a",
    "inner b",
    "P-23.5 node --test with a name pattern that matches no test fails",
  ]);
});

test("a nested failure credits nothing", () => {
  const tap = [
    "TAP version 13",
    "# ✔ ok one (0.21575ms)",
    "# ✖ bad one (0.068334ms)",
    "# ℹ fail 1",
    ...fileOnlyPoint,
  ].join("\n");
  assert.deepEqual(nestedLeafPasses(tap), []);
});

test("a file point with no nested results credits nothing", () => {
  assert.deepEqual(nestedLeafPasses(["TAP version 13", ...fileOnlyPoint].join("\n")), []);
});

test("--verify-files still refuses a baseline file whose own run reports only the file point", () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [here("./monotonic-pins.mjs"), "--verify-files", here("./repro-merge-strict.test.mjs")], { env, encoding: "utf8" });
  assert.ifError(run.error);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /repro-merge-strict\.test\.mjs: no passing test/);
});
