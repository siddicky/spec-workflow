import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

if (process.env.STUDY_PIN_UNICODE_FIXTURE === "1") {
  test("P-7.1 first", () => {});
  test("P-7.2 second", () => {});
  test("P-7.3 before\u2028after", () => {});
} else {
  test("a Unicode line separator after the prefix preserves pin credit", () => {
    const runner = fileURLToPath(new URL("./study-pins.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [runner, "P-7", fileURLToPath(import.meta.url)], {
      encoding: "utf8",
      env: { ...process.env, STUDY_PIN_UNICODE_FIXTURE: "1" },
    });

    assert.ifError(result.error);
    assert.match(result.stdout, /^# pass 3$/m);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}
