import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

if (process.env.STUDY_PIN_NAME_FIXTURE === "1") {
  test("P-7.1 first", () => {});
  test("P-7.2 second", () => {});
  test("P-7.3 ", () => {});
} else {
  test("a passing pin name can end with the required separator", () => {
    const runner = fileURLToPath(new URL("./study-pins.mjs", import.meta.url));
    const fixture = fileURLToPath(import.meta.url);
    const result = spawnSync(process.execPath, [runner, "P-7", fixture], {
      encoding: "utf8",
      env: { ...process.env, STUDY_PIN_NAME_FIXTURE: "1" },
    });

    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.match(result.stdout, /^# pass 3$/m);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}
