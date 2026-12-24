import assert from "node:assert/strict";
import { test } from "node:test";
import { commandRunsFile } from "../bin/check-delta.mjs";

const cases = [
  [`bash -c 'FILE=a.test.ts:12; cd src && npx vitest run "$FILE"'`, "src/a.test.ts"],
  [`bash -c 'FILE=src/a.test.ts:12:3; npx vitest run "$FILE"'`, "src/a.test.ts"],
  [
    `bash -c 'FILE=tests/test_x.py::test_one; uv run --directory backend pytest "$FILE"'`,
    "backend/tests/test_x.py",
  ],
];

for (const [cmd, file] of cases) {
  test(cmd, () => assert.equal(commandRunsFile(cmd, file), true, file));
}
