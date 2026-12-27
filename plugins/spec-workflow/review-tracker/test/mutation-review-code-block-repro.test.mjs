import assert from "node:assert/strict";
import { test } from "node:test";
import { citedLines, decideMutation, withReview } from "../../skills/spec-guard/scripts/mutation-results.mjs";

const file = "Budget.tla";
const change = { file, id: "number@9:12.1", outcome: "open" };
const caught = { file, id: "number@2:3.1", outcome: "caught" };
const source = "Amounts == 1..3";
const texts = new Map([[file, [...Array(8).fill(""), source]]]);
const verdict = `CHANGE ${file}:${change.id}: HARMLESS — ${file}:9: ${source} BECAUSE the fixed amount is never read`;
const fence = "```";

for (const [name, answer] of [
  ["an indented code block", `    ${verdict}`],
  ["a tab-indented code block", `\t${verdict}`],
  ["a verdict on a code fence opening line", fence + verdict],
  ["a verdict inside an unclosed code fence", `${fence}CHANGE ${file}:${caught.id}: NOT SURE — example only\n${verdict}`],
]) {
  test(name + " leaves the mutation open", () => {
    const changes = withReview([caught, change], { answer, cited: citedLines(answer, texts) });
    assert.deepEqual([changes[1].outcome, decideMutation(changes).isComplete], ["open", false]);
  });
}
