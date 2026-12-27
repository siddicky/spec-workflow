import test from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";

test("Pytest line-only output is unresolved for a plain assertion", async (t) => {
  const file = "/repo/test_x.py";
  const source = "def test_body():\n    assert 1 == 2\n";
  // pytest 8.4.2 --tb=line -q output with the checkout path shortened.
  const text = [
    "F                                                                        [100%]",
    "=================================== FAILURES ===================================",
    `${file}:2: AssertionError`,
    "=========================== short test summary info ============================",
    "FAILED test_x.py::test_body - AssertionError",
    "1 failed in 0.01s",
    "",
  ].join("\n");
  for (const cmd of ["pytest --tb=line -q test_x.py", "make test"]) {
    await t.test(cmd, () => {
      const result = classifyRun({ cmd, text, source, file, phase: "validate", exit: 1 });
      assert.deepEqual([result.class, result.executed], ["unresolved", 0]);
    });
  }
});
