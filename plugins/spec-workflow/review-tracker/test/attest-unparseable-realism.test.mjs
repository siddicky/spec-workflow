import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRepros } from "../server/impl.mjs";

test("an unparseable rating beginning with EDGE counts as EXPECTED", () => {
  const { blocks } = parseRepros([
    "REPRO R-1: a merge records a duplicate row",
    "FILE: tests/duplicate-merge.test.mjs",
    "CMD: node --test tests/duplicate-merge.test.mjs",
    'CITES: AC-1 — "every merge records one row"',
    "REALISM: EDGE_CASE — trigger: concurrent merges; signal: a duplicate row",
    "```js",
    'throw new Error("fixture defect");',
    "```",
  ].join("\n"));

  assert.equal(blocks[0].problem, null);
  assert.equal(blocks[0].realism?.rating, "EXPECTED");
});
