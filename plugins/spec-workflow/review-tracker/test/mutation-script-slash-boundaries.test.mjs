import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMutation, mutationsOf } from "../server/mutation-rules.mjs";

const declarations = [
  ["javascript", 'import "./setup.mjs"'],
  ["typescript", 'import { input } from "./input.mjs"'],
  ["javascript", 'export { input } from "./input.mjs"'],
];

for (const [language, declaration] of declarations) {
  test(`regex statement following ${declaration}`, () => {
    const source = `${declaration}\n/pattern < 7/.test(input) && report(input)`;
    const changes = mutationsOf(source, language);
    assert.deepEqual(changes.map((change) => applyMutation(source, change)), [
      `${declaration}\n/pattern < 7/.test(input) || report(input)`,
    ]);
  });
}

const divisions = [
  ["javascript", "const quotient = { valueOf() { return base } }\n  / 2 / scale"],
  ["typescript", "const quotient = function () { return base }\n  / 2 / scale"],
  ["javascript", "function divide(await, yield) { return await / 2 / yield }"],
];

for (const [language, source] of divisions) {
  test(`division in ${source}`, () => {
    const changes = mutationsOf(source, language);
    assert.deepEqual(changes.map((change) => applyMutation(source, change)), [
      source.replace("/ 2 /", "/ 3 /"),
      source.replace("/ 2 /", "/ 1 /"),
    ]);
  });
}
