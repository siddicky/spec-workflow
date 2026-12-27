import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMutation, mutationsOf } from "../server/mutation-rules.mjs";

const divisions = [
  ["javascript", "let of = y;\nconst n = of / 2 / y;"],
  ["javascript", "const n = function() {} / 2 / y;"],
  ["typescript", "const n = value! / 2 / y;"],
];

for (const [language, source] of divisions) {
  test(`${language}: ${source}`, () => {
    const changes = mutationsOf(source, language);
    assert.deepEqual(changes.map((change) => applyMutation(source, change)), [
      source.replace("/ 2 /", "/ 3 /"),
      source.replace("/ 2 /", "/ 1 /"),
    ]);
  });
}

for (const keyword of ["break", "continue"]) {
  test(`a regex statement after ${keyword} stays masked`, () => {
    const source = `while (ready) { ${keyword}\n/a < 7/.test(input); }`;
    assert.deepEqual(mutationsOf(source, "javascript"), []);
  });
}

for (const separator of ["\r", "\u2028", "\u2029"]) {
  test(`a line comment ends at ${JSON.stringify(separator)}`, () => {
    const source = `// note${separator}const n = 7;`;
    const changes = mutationsOf(source, "javascript", { lines: new Set([2]) });
    assert.deepEqual(changes.map(({ id }) => id), ["number@2:11.1", "number@2:11.2"]);
  });
}
