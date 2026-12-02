import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

if (process.env.STUDY_PIN_RUNNER_FIXTURE === "1") {
  test("P-7.1 passing pin", () => {});
  test("P-7.2 passing pin", () => {});
  describe("P-7.3 suite without a passing test", () => {
    describe("nested suite", () => {
      test("skipped leaf", { skip: true }, () => {});
    });
  });
} else {
  test("a nested suite with only a skipped leaf cannot satisfy a pin", () => {
    const runner = fileURLToPath(new URL("./study-pins.mjs", import.meta.url));
    const fixture = fileURLToPath(import.meta.url);
    const result = spawnSync(process.execPath, [runner, "P-7", fixture], {
      encoding: "utf8",
      env: { ...process.env, STUDY_PIN_RUNNER_FIXTURE: "1" },
    });

    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.match(result.stdout, /ok \d+ - skipped leaf # SKIP/);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /P-7\.3/);
  });
}
