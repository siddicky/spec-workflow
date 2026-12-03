import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("./study-pins.mjs", import.meta.url));

function runPins(t, source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-pin-suite-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "fixture.test.mjs");
  fs.writeFileSync(file, source);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [runner, "P-7", file], { encoding: "utf8", env });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

describe("study-pins runner: suites and empty runs", () => {
  test("an empty describe() cannot credit a pin", (t) => {
    const result = runPins(t, `import { describe, test } from "node:test";
describe("P-7.1 empty suite", () => {});
test("P-7.2 second", () => {});
test("P-7.3 third", () => {});
`);
    assert.match(result.stdout, /^ok \d+ - P-7\.1 empty suite$/m);
    assert.match(result.stdout, /type: 'suite'/);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /^study-pins: no passing test .* for P-7\.1$/m, result.stderr);
  });

  test("a run in which Node executed zero tests is refused", (t) => {
    const result = runPins(t, `import { describe } from "node:test";
describe("P-7.1 only a suite", () => {});
`);
    assert.match(result.stdout, /^# tests 0$/m);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /^study-pins: Node executed zero tests$/m, result.stderr);
  });

  test("leaf tests inside a describe() still credit their pins", (t) => {
    const result = runPins(t, `import { describe, it } from "node:test";
describe("group", () => {
  it("P-7.1 first", () => {});
  it("P-7.2 second", () => {});
  it("P-7.3 third", () => {});
});
`);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});
