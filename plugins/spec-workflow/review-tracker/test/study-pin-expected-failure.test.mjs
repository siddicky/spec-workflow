import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

if (process.env.STUDY_PIN_EXPECTED_FAILURE_FIXTURE === "1") {
  test("P-7.1 expected rejection", { expectFailure: true }, () => {
    throw new Error("expected rejection");
  });
  test("P-7.2 second", () => {});
  test("P-7.3 third", () => {});
} else {
  test("a throwing expectFailure test cannot credit a pin", () => {
    const runner = fileURLToPath(new URL("./study-pins.mjs", import.meta.url));
    const fixture = fileURLToPath(import.meta.url);
    const result = spawnSync(process.execPath, [runner, "P-7", fixture], {
      encoding: "utf8",
      env: { ...process.env, STUDY_PIN_EXPECTED_FAILURE_FIXTURE: "1" },
    });

    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.match(result.stdout, /^ok \d+ - P-7\.1 expected rejection # EXPECTED FAILURE$/m);
    assert.match(result.stdout, /^# pass 3$/m);
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stderr, /^study-pins: no passing test .* for P-7\.1$/m, result.stderr);
  });
}
