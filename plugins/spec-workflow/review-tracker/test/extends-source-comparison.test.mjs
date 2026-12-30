import test from "node:test";
import assert from "node:assert/strict";
import { declaresACase, hasNewAssertion } from "../server/test-lifecycle.mjs";

const js = 'test("one", () => { assert.equal(f(), 4); });\n';
const py = "def test_one():\n    assert f() == 4\n";
const wrapped = "def test_one():\n    assert (\n        f() == 4\n    )\n";

test("extension credit follows the case and assertion rather than their layout", async (t) => {
  const inputs = [
    ["quoted skip key", "a.test.mjs", js,
      js + 'test("two", { "skip": true }, () => assert.ok(g()));\n', [false, false]],
    ["bracket skip call", "a.test.mjs", js,
      js + 'test["skip"]("two", () => assert.ok(g()));\n', [false, false]],
    ["pytest skipif", "test_a.py", py,
      py + '@pytest.mark.skipif(True, reason="unsupported")\ndef test_two():\n    assert g()\n',
      [false, false]],
    ["reflowed assertion", "test_a.py", py, wrapped, [false, false]],
    ["changed expected value on continuation line", "test_a.py", wrapped,
      wrapped.replace("== 4", "== 6"), [false, true]],
  ];
  for (const [name, file, before, after, expected] of inputs) {
    await t.test(name, () => assert.deepEqual(
      [declaresACase(before, after, file), hasNewAssertion(before, after, file)],
      expected,
    ));
  }
});
