import { test } from "node:test";
import assert from "node:assert/strict";
import { readJUnit } from "../server/test-reports.mjs";

test("JUnit evidence requires well-formed XML", async (t) => {
  const report = (output) =>
    `<testsuite><testcase classname="a" name="gives 4"><system-out>${output}</system-out><failure/></testcase></testsuite>`;
  assert.deepEqual(readJUnit(report("diagnostic")), [{ name: "{} > a | gives 4", result: "failed" }]);
  for (const [label, output] of [
    ["literal escape character", "\u001b[31m"],
    ["numeric reference to NUL", "&#0;"],
  ]) {
    await t.test(label, () => assert.equal(readJUnit(report(output)), null));
  }
});
