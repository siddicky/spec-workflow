import assert from "node:assert/strict";
import { test } from "node:test";
import { citedLines, decideMutation, withReview } from "../../skills/spec-guard/scripts/mutation-results.mjs";

const FILE = "Budget.tla";
const COPY = '/\\ state # "needs <!-- review"';
const texts = new Map([[FILE, [...Array(8).fill("x"), `  ${COPY}`]]]);
const change = { file: FILE, id: "number@9:12.1", outcome: "open" };
const other = { file: FILE, id: "number@9:20.1", outcome: "open" };
const caught = { file: FILE, id: "number@2:3.1", outcome: "caught" };
const REASON = "the state is refused before the changed value is read";
const harmless = ({ id }, reason = REASON) => `CHANGE ${FILE}:${id}: HARMLESS — ${FILE}:9: ${COPY} BECAUSE ${reason}`;
const FENCE = "```";

const settledBy = (answer) => {
  const [first, second, last] = withReview([change, other, caught], { answer, cited: citedLines(answer, texts) });
  return [first.outcome, second.outcome, decideMutation([first, last]).isComplete];
};
const CLOSED = ["harmless, reviewed", "open", true];
const OPEN = ["open", "open", false];

test("P-9.4 an answer that holds only verdict lines and empty lines settles what they say", () => {
  assert.deepEqual(settledBy(harmless(change)), CLOSED);
  assert.deepEqual(settledBy(`\n${harmless(change)}\r\n\r\nCHANGE ${FILE}:${other.id}: NOT SURE — no idea\n`), CLOSED);
});

test("P-9.4 a verdict that is hidden, an example or taken back in other words settles nothing", () => {
  const verdict = harmless(change);
  for (const [what, answer] of [
    ["a comment", `I do not settle this change.\n<!--\n${verdict}\n-->`],
    ["only a comment", `<!--\n${verdict}\n-->`],
    ["a comment on the line", `<!-- ${verdict} -->`],
    ["a fenced example", `An example of the form, I do not settle this change:\n${FENCE}\n${verdict}\n${FENCE}`],
    ["a fence without words", `${FENCE}text\n${verdict}\n${FENCE}`],
    ["an indented example", `An example of the form:\n\n    ${verdict}`],
    ["a quote", `> ${verdict}`],
    ["words before it", `This is only how a line would look:\n${verdict}`],
    ["words behind it", `${verdict}\nI take that back.`],
    ["a hidden reason", harmless(change, `<!-- ${REASON} -->`)],
    ["a comment between two other lines", `CHANGE ${FILE}:${other.id}: AFFECTS — <!--\n${verdict}\nCHANGE ${FILE}:number@2:3.1: AFFECTS — -->`],
  ]) assert.deepEqual(settledBy(answer), OPEN, what);
});
