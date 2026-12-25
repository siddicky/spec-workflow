import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

const fields =
  "reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/price/`; interface price(order)";
const wrappedId = `- <span @click="open">AC-4: ${fields}</span>`;
const wrappedField = `AC-4: <span @click="open">${fields}</span>`;
const cases = [
  ["inline HTML in a Notes list", wrappedId, wrappedId],
  ["HTML block with a tag after the AC id", `<details>\n${wrappedField}\n</details>`, wrappedField],
  ["indented code with a tag after the AC id", `    ${wrappedField}`, wrappedField],
];

for (const [name, body, line] of cases) {
  test(name, () => {
    const plan = `# Pricing

## Steps

1. Implement pricing.
   Files: \`src/price.mjs\`.
   Depends on: step 2
2. Implement the reference.
   Files: \`src/ref/price.mjs\`, \`test/oracle/price.oracle.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-4 | 1 | [behavioral_test] [new] \`node test/oracle/price.oracle.mjs\` |

## Notes

${body}
`;
    const { problems, referenceOracles } = parsePlan(plan, process.env.PATH, process.cwd());
    assert.deepEqual(referenceOracles, []);
    assert.deepEqual(problems.filter((problem) => problem.startsWith("reference oracle")), [
      `reference oracle declaration that is not read: "${line}": write it as \`- AC-<n>: reference step <N>; files ...; corpus ...; interface ...\` in the plan's one "## Reference oracles" section, outside HTML`,
    ]);
  });
}
