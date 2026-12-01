import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

if (process.env.EXPECT_TESTS_UNICODE_FIXTURE === "1") {
  test("X-1 passing", () => {});
  test("X-1 skipped\u2028suffix", { skip: true }, () => {});
} else {
  test("the pin wrapper refuses a skipped duplicate with a Unicode line separator", () => {
    const wrapper = fileURLToPath(new URL("./helpers/expect-tests.mjs", import.meta.url));
    const result = spawnSync(
      process.execPath,
      [wrapper, fileURLToPath(import.meta.url), "X-1"],
      {
        encoding: "utf8",
        env: childEnv({ EXPECT_TESTS_UNICODE_FIXTURE: "1" }),
      },
    );
    assert.ok(result.stdout.includes("X-1 skipped\u2028suffix # SKIP"), result.stdout);
    assert.equal(result.status, 1, result.stdout + result.stderr);
  });
}
