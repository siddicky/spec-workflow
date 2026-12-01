import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

test("X-1 passing", () => {});
test("X-1 ", { skip: true }, () => {});

test("the wrapper refuses a skipped entry whose name ends at the pin separator", () => {
  const wrapper = fileURLToPath(new URL("./helpers/expect-tests.mjs", import.meta.url));
  const fixture = fileURLToPath(import.meta.url);
  const result = spawnSync(process.execPath, [wrapper, fixture, "X-1"], {
    encoding: "utf8",
    env: childEnv(),
  });
  assert.match(result.stdout, /^ok \d+ - X-1 {2}# SKIP$/m);
  assert.equal(result.status, 1, result.stdout + result.stderr);
});
