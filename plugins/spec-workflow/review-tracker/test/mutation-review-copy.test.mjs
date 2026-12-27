import assert from "node:assert/strict";
import { test } from "node:test";
import { citedLines, withReview } from "../../skills/spec-guard/scripts/mutation-results.mjs";

const FILE = "Budget.tla";
const change = { file: FILE, id: "number@9:12.1", outcome: "open" };
const other = { file: FILE, id: "number@9:12.2", outcome: "open" };
const LINE = '  /\\ state   # "needs  review"';
const texts = new Map([[FILE, [...Array(8).fill("x"), LINE]]]);
const REASON = "BECAUSE the state is refused before the changed value is read";

const harmless = (copy, { id } = change) => `CHANGE ${FILE}:${id}: HARMLESS — ${FILE}:9: ${copy} ${REASON}`;
const outcomesAfter = (answer) => withReview([change, other], { answer, cited: citedLines(answer, texts) }).map(({ outcome }) => outcome);

test("P-9.4 a copy closes a change only with the same blanks as the line", () => {
  assert.deepEqual(outcomesAfter(harmless(LINE.trim())), ["harmless, reviewed", "open"]);
  for (const copy of [
    LINE.trim().replace("needs  review", "needs review"),
    LINE.trim().replace("state   #", "state #"),
    LINE.trim().replace("state   #", "state\t  #"),
  ]) assert.deepEqual(outcomesAfter(harmless(copy)), ["open", "open"], JSON.stringify(copy));
});

test("P-9.4 an id without its last part names every change that begins with it", () => {
  const both = `${harmless(LINE.trim())}\n${harmless(LINE.trim(), other)}`;
  assert.deepEqual(outcomesAfter(both), ["harmless, reviewed", "harmless, reviewed"]);
  for (const line of [`${FILE}:number@9:12 AFFECTS the limit after all`, "I am no longer sure about number@9:12."])
    assert.deepEqual(outcomesAfter(`${both}\n${line}`), ["open", "open"], line);
  assert.deepEqual(outcomesAfter(`${both}\nCHANGE ${FILE}:number@9:1: NOT SURE — another place`), ["harmless, reviewed", "harmless, reviewed"]);
});
