import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const gate = fileURLToPath(new URL("./helpers/require-pins.mjs", import.meta.url));
function runGate(t, source, pins) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "require-pins-suite-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "pins.test.mjs");
  fs.writeFileSync(file, `import { test, describe } from "node:test";\n${source}\n`);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [gate, "--pins", pins, file], { encoding: "utf8", env });
}

test("a pin named on a describe() suite whose tests are all skipped is refused", (t) => {
  const r = runGate(t, 'describe("P-1.1 suite", () => { test("body", { skip: true }, () => { throw new Error("never"); }); });\ntest("unrelated", () => {});', "P-1.1");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /pin P-1\.1 names a describe\(\) suite, not a test/);
  assert.match(r.stdout, /require-pins: 0 of 1 pins passed/);
});

test("a pin named on a describe() suite whose tests pass is refused too", (t) => {
  const r = runGate(t, 'describe("P-1.1 suite", () => { test("body", () => {}); });', "P-1.1");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /pin P-1\.1 names a describe\(\) suite, not a test/);
});

test("a pin on a passing test, top level or inside an unnamed suite, still passes", (t) => {
  const r = runGate(t, 'test("P-1.1 top", () => {});\ndescribe("group", () => { test("P-1.2 nested", () => {}); });', "P-1.1,P-1.2");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /require-pins: 2 of 2 pins passed/);
});

test("two passing suites named with the same pin are refused and the count never goes below zero", (t) => {
  const r = runGate(t, 'describe("P-1.1 a", () => { test("x", () => {}); });\ndescribe("P-1.1 b", () => { test("y", () => {}); });', "P-1.1");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /require-pins: 0 of 1 pins passed/);
});
