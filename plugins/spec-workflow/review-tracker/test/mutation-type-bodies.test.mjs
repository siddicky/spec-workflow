import { test } from "node:test";
import assert from "node:assert/strict";
import { mutationsOf } from "../server/mutation-rules.mjs";

const lines = (...parts) => parts.join("\n");
const made = (text, language = "typescript") => mutationsOf(text, language).map(({ id, after }) => [id, after]);

const CASES = {
  "a union with an object and a number in a type": [
    lines("type R = { ok: true } | 5;", "const a = 1 < 2;"),
    [
      ["number@2:11.1", "const a = 2 < 2;"], ["number@2:11.2", "const a = 0 < 2;"], ["comparison@2:13", "const a = 1 <= 2;"],
      ["number@2:15.1", "const a = 1 < 3;"], ["number@2:15.2", "const a = 1 < 1;"],
    ],
  ],
  "an interface with literals and a method": [
    lines(
      "interface I {", "  a: true;", "  b: 5", "  m(x: 1): false", "}",
      "function f() { return true }",
    ),
    [["boolean@6:23", "function f() { return false }"]],
  ],
  "a type over several lines without a semicolon, and the code behind it": [
    lines(
      "type U =", "  | { ok: true }", "  | (1 extends 2 ? 3 : 4)", "  | { -readonly [K in keyof T]-?: false }",
      "const x = a && b",
    ),
    [["logical@5:13", "const x = a || b"]],
  ],
  "a line that starts with a sign behind a type without a semicolon": [
    lines("type A = string", "-a", "type B = string", "!b"),
    [["arithmetic@2:1", "+a"], ["negation@4:1", "b"]],
  ],
  "an exported and a generic type": [
    lines("export type A = 1", "type B<T> = T extends 2 ? true : false", "export interface C { d: 3 }", "true"),
    [["boolean@4:1", "false"]],
  ],
  "the default of a type parameter": [
    "type A<T = 1> = 2",
    [["number@1:12.1", "type A<T = 2> = 2"], ["number@1:12.2", "type A<T = 0> = 2"]],
  ],
  "what stands before the braces of an interface": [
    "interface A extends B<1> { c: 2 }",
    [["number@1:23.1", "interface A extends B<2> { c: 2 }"], ["number@1:23.2", "interface A extends B<0> { c: 2 }"]],
  ],
  "a type at the end of a block": [
    "function f() { type A = 1 } true",
    [["boolean@1:29", "function f() { type A = 1 } false"]],
  ],
  "the value of a variable named type": [
    lines("let type = true", "type = false", "const interface_ = { type: true, interface: false }"),
    [
      ["boolean@1:12", "let type = false"], ["boolean@2:8", "type = true"],
      ["boolean@3:28", "const interface_ = { type: false, interface: false }"],
      ["boolean@3:45", "const interface_ = { type: true, interface: true }"],
    ],
  ],
  "a function named type": [
    lines("function type() { return true }", "type(1)"),
    [["boolean@1:26", "function type() { return false }"], ["number@2:6.1", "type(2)"], ["number@2:6.2", "type(0)"]],
  ],
  "the statement behind the word type on a line of its own": [
    lines("type", "a = true"),
    [["boolean@2:5", "a = false"]],
  ],
  "an annotation, a return type and a type argument": [
    lines("let a: true;", "function f(): false {}", "g<1>()"),
    [
      ["boolean@1:8", "let a: false;"], ["boolean@2:15", "function f(): true {}"],
      ["number@3:3.1", "g<2>()"], ["number@3:3.2", "g<0>()"],
    ],
  ],
};

for (const [name, [text, changes]] of Object.entries(CASES)) {
  test(`changes in TypeScript around ${name}`, () => {
    assert.deepEqual(made(text), changes);
  });
}

test("JavaScript keeps the changes behind the words type and interface", () => {
  assert.deepEqual(made(lines("type A = true", "interface B { c: false }"), "javascript"), [
    ["boolean@1:10", "type A = false"], ["boolean@2:18", "interface B { c: true }"],
  ]);
});
