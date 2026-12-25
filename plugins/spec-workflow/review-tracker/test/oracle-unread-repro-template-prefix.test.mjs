import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

const rest = "2; files 'src/ref/price.mjs', 'test/oracle/price.oracle.mjs'; corpus 'test/oracle/corpus/price/'; interface price(order)";
const fields = `reference step ${rest}`;
const declaration = `- AC-4: ${fields}`;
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

`;

const beforeId = `- <span @title="'<!--'">AC-4: ${fields}</span> <!-- reviewed -->`;
const afterId = `AC-4: <span [title]="'<!--'">${fields}</span> <!-- reviewed -->`;
const inSection = `<span [title]="'<!--'">AC-4: ${fields}</span> <!-- reviewed -->`;
const fragment = `AC-4: refer<span #ref>ence</span> step ${rest}`;
const listFragment = `- AC<span #ref>-4</span>: ${fields}`;
const cases = [
  ["comment opener inside a tag before the AC id", "Notes", beforeId, beforeId],
  ["comment opener inside a tag before the fields", "Notes", afterId, afterId],
  ["comment opener inside a tag in the oracle section", "Reference oracles", inSection, inSection],
  ["comment opener inside a multiline tag", "Notes", `<details\n  [title]="'<!--'">\n${declaration}\n</details>`, declaration],
  ["a template tag splits the AC id in a list", "Notes", listFragment, listFragment],
  ["a template tag splits a field word in indented code", "Notes", `    ${fragment}`, fragment],
  ["a template tag splits a field word in an HTML block", "Notes", `<details>\n${fragment}\n</details>`, fragment],
];

for (const [name, line] of [
  ["the AC id", `AC<span #ref>-4</span>: ${fields}`],
  ["the first field word", `AC-4: refer<span #ref>ence</span> step ${rest}`],
  ["the second field word", `AC-4: reference st<span #ref>ep</span> ${rest}`],
  ["the task box", `- [<span #ref> </span>] AC-4: ${fields}`],
]) {
  cases.push([`template tag inside ${name}`, "Notes", line, line]);
}

for (const [name, heading, body, line] of cases) {
  test(name, () => {
    const { problems, referenceOracles } = parsePlan(`${plan}## ${heading}\n\n${body}\n`, process.env.PATH, process.cwd());
    assert.deepEqual(referenceOracles, []);
    assert.deepEqual(problems.filter((problem) => problem.startsWith("reference oracle")), [
      `reference oracle declaration that is not read: "${line}": write it as \`- AC-<n>: reference step <N>; files ...; corpus ...; interface ...\` in the plan's one "## Reference oracles" section, outside HTML`,
    ]);
  });
}
