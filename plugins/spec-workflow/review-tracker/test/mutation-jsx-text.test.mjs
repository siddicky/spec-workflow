import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMutation, languageOf, mutationsOf } from "../server/mutation-rules.mjs";

const cases = [
  ["View.jsx", "export const View = () => <p>7 + 2{count < limit}</p>;"],
  ["View.tsx", "export const View = () => <p>Don't wait{count < limit}</p>;"],
];

for (const [file, source] of cases) {
  test(`${file} mutates the embedded comparison`, () => {
    const changes = mutationsOf(source, languageOf(file), { lines: new Set([1]) });
    assert.deepEqual(changes.map((change) => applyMutation(source, change)), [
      source.replace("count < limit", "count <= limit"),
    ]);
  });
}
