import assert from "node:assert/strict";
import { test } from "node:test";
import { mutationsOf } from "../server/mutation-rules.mjs";

const cases = [
  ["a continued IF conjunct", [
    "Init ==",
    "  /\\ a = 0",
    "  /\\ IF b = 1",
    "        THEN c = 2",
    "        ELSE c = 3",
    "  /\\ d = 4",
  ], [6]],
  ["a continued parenthesized conjunct", [
    "Init ==",
    "  /\\ a = 0",
    "  /\\ (b = 1",
    "      \\/ b = 2)",
    "  /\\ c = 3",
  ], [5]],
  ["a wrapped infix conjunction", [
    "Init == (a = 0",
    "  /\\ b = 1)",
  ], []],
];

for (const [name, lines, expected] of cases) {
  test(name, () => {
    const changes = mutationsOf(lines.join("\n"), "tla");
    assert.deepEqual(
      changes.filter(({ kind }) => kind === "condition").map(({ line }) => line),
      expected,
    );
  });
}

test("the first list bullet after PROVE is protected", () => {
  const source = [
    "---- MODULE M ----",
    "THEOREM Example ==",
    "  ASSUME TRUE",
    "  PROVE",
    "    /\\ TRUE",
    "    /\\ TRUE",
    "====",
  ].join("\n");
  const bulletChanges = mutationsOf(source, "tla")
    .filter(({ kind }) => kind === "condition" || kind === "logical")
    .map(({ kind, line }) => [kind, line]);
  assert.deepEqual(bulletChanges, [["condition", 6], ["logical", 6]]);
});
