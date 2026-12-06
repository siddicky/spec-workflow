// REPRO block boundaries of an attester's answer: KI-11 (a REPRO header glued to an underscore or digit is still a
// boundary) and KI-12 (a fixture that nests a fence of the other character and a REPRO header is content, not the start
// of the next block). Pure: parseRepros only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRepros } from "../server/impl.mjs";

const edgeNote = [
  "REPRO R-1: error text could name the field",
  "FILE: tests/note-one.test.mjs",
  "CMD: node --test tests/note-one.test.mjs",
  "CITES: none",
  "REALISM: EDGE — trigger: a renamed field; signal: a vague error",
  "```js",
  'import { test } from "node:test";',
  'test("t", () => { throw new Error("x"); });',
  "```",
];

test("KI-11: an unclosed block under a REPRO_ header is a malformed block, not text of the note before it", () => {
  const answer = [...edgeNote, "REPRO_BROKEN: the next merge drops a row", "```js", 'test("t", () => {});', "ATTEST T-1: PARTIAL — reviewed"].join("\n");
  const { blocks } = parseRepros(answer);
  assert.equal(blocks.length, 2, JSON.stringify(blocks));
  assert.equal(blocks[0].problem, null, "the note before it stays well formed");
  assert.ok(blocks[1].problem, "the REPRO_ block is malformed");
  for (const header of ["REPRO_2: x", "REPRO2: x", "repro-broken: x"]) {
    const b = parseRepros([...edgeNote, header, "ATTEST T-1: PARTIAL — r"].join("\n")).blocks;
    assert.equal(b.length, 2, `${header} is a boundary`);
  }
  assert.equal(parseRepros([...edgeNote, "Reproduction steps are in the file.", "ATTEST T-1: PARTIAL — r"].join("\n")).blocks.length, 1, "prose that starts with a word is not a boundary");
});

test("KI-12: a fixture with a ~~~ fence and a REPRO header inside a ``` block is content", () => {
  const answer = [
    "REPRO R-1: the parser drops a nested block",
    "FILE: tests/nested.test.mjs",
    "CMD: node --test tests/nested.test.mjs",
    'CITES: P-1.1 — "every merge records one row"',
    "REALISM: EDGE — trigger: a fixture that quotes an answer; signal: a dropped block",
    "```js",
    'import { test } from "node:test";',
    "const fixture = `",
    "REPRO R-9: inner",
    "FILE: tests/inner.test.mjs",
    "CMD: node --test tests/inner.test.mjs",
    "~~~js",
    "inner();",
    "~~~",
    "`;",
    'test("t", () => { throw new Error(fixture); });',
    "```",
    "ATTEST T-1: PARTIAL — reviewed",
  ].join("\n");
  const { blocks } = parseRepros(answer);
  assert.equal(blocks.length, 1, JSON.stringify(blocks));
  assert.equal(blocks[0].problem, null, blocks[0].problem);
  assert.match(blocks[0].content, /REPRO R-9: inner[\s\S]*~~~js[\s\S]*throw new Error\(fixture\)/);
});

test("an unclosed ``` block that swallows the next block's header and ``` fence is still reported", () => {
  const answer = [
    "REPRO R-1: one",
    "FILE: tests/a.test.mjs",
    "CMD: node --test tests/a.test.mjs",
    "```js",
    "a();",
    "REPRO R-2: two",
    "FILE: tests/b.test.mjs",
    "CMD: node --test tests/b.test.mjs",
    "```js",
    "b();",
    "```",
    "ATTEST T-1: PARTIAL — reviewed",
  ].join("\n");
  const { blocks } = parseRepros(answer);
  assert.ok(blocks.some((b) => b.problem), JSON.stringify(blocks));
});
