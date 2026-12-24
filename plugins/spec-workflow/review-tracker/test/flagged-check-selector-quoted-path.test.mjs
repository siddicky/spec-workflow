import assert from "node:assert/strict";
import { test } from "node:test";
import { commandRunsFile } from "../bin/check-delta.mjs";

const cases = [
  [`pytest "other tests/test_x.py::TestA::test_b[case 1]"`, "tests/test_x.py"],
  [`cd tests && pytest "../other tests/test_x.py::test_one"`, "tests/test_x.py"],
  [`npx vitest run "other tests/a.test.ts:12:3"`, "src/a.test.ts"],
  [`pytest "other/test x.py::test_one"`, "tests/test x.py"],
  [`pytest "other/test_x.py::test_case[read tests/test_x.py:12 okay]"`, "tests/test_x.py"],
];

for (const [cmd, file] of cases) {
  test(cmd, () => assert.equal(commandRunsFile(cmd, file), false, file));
}
