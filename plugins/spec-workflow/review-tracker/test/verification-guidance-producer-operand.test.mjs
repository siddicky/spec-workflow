import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { namedPathsOf } from "../server/impl.mjs";

test("P-18.3 the plan format describes a script after bash as a declared operand", () => {
  const script = "scripts/x/check.sh";
  assert.deepEqual(namedPathsOf(`./${script}`, []), [script]);
  assert.deepEqual(namedPathsOf(`bash ${script}`, []), []);
  assert.deepEqual(namedPathsOf(`bash ${script}`, [script]), [script]);

  const docs = readFileSync("docs/plan-format.md", "utf8");
  const prose = docs.split("\n").find((line) => line.startsWith("**Producer inference.**"));
  assert.ok(prose, "expected the producer inference guidance");
  assert.doesNotMatch(
    prose,
    /the program itself[^.\n]*?\(.*?`scripts\/x\/check\.sh` after `bash`.*?\)/i,
    "a script after bash is an operand and only names a path when Files: declares it",
  );
});
