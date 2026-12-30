import test from "node:test";
import assert from "node:assert/strict";
import { addsACase, changesCode } from "../server/test-lifecycle.mjs";

test("extension reports require a substantive edit to the named file", () => {
  const before = 'for (const n of cases) test(`value ${n}`, () => assert.equal(value(n), n));\n';
  const after = before.replace(/;\n$/, "\n");
  assert.equal(changesCode(before, after, "test/value.test.mjs"), false);
});

test("a path in a JUnit case title does not identify the case's file", () => {
  const file = "test/a.test.mjs";
  const passed = (name) => ({ name, result: "passed" });
  const before = [passed(`${file} | returns four`)];
  const after = [
    ...before,
    passed(`test/b.test.mjs | loads ${file} | optional example`),
  ];
  assert.equal(addsACase(before, after, file), false);
});
