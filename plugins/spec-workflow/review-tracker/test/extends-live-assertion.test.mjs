import test from "node:test";
import assert from "node:assert/strict";
import { hasNewAssertion } from "../server/test-lifecycle.mjs";

const file = "test/value.test.mjs";
const before = 'test("four", () => {\n  assert.equal(value(), 4);\n});\n';

test("only live assertion changes can satisfy the assertion arm of extends", async (t) => {
  const cases = {
    "line-wrapped assertion": before.replace(
      "assert.equal(value(), 4);",
      "assert.equal\n    (value(), 4);",
    ),
    "diagnostic text": before + 'console.log("assert that the fixture loaded");\n',
    "literal example": before + "const example = `\nassert.equal(value(), 6);\n`;\n",
    "multiline skip options": before
      + 'test("six",\n  { skip: true },\n  () => assert.equal(value(), 6));\n',
  };

  for (const [name, after] of Object.entries(cases)) {
    await t.test(name, () => assert.equal(hasNewAssertion(before, after, file), false));
  }
});
