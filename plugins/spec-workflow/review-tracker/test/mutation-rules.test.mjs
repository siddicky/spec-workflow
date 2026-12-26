import { test } from "node:test";
import assert from "node:assert/strict";
import { applyMutation, languageOf, mutationsOf, orderOf } from "../server/mutation-rules.mjs";

const lines = (...parts) => parts.join("\n");
const made = (text, language) => mutationsOf(text, language).map(({ id, after }) => [id, after]);
const changedLines = (text, language) => mutationsOf(text, language).map(({ after }) => after);

const FIXED_LISTS = {
  javascript: {
    text: lines("a <= b", "a + b", "a && b", "true", "!a", "7", "a === b", "a++", "a -= b"),
    changes: [
      ["comparison@1:3", "a < b"], ["arithmetic@2:3", "a - b"], ["logical@3:3", "a || b"], ["boolean@4:1", "false"],
      ["negation@5:1", "a"], ["number@6:1.1", "8"], ["number@6:1.2", "6"], ["comparison@7:3", "a !== b"],
      ["arithmetic@8:2", "a--"], ["arithmetic@9:3", "a += b"],
    ],
  },
  typescript: {
    text: lines("a <= b", "a + b", "a && b", "true", "!a", "7", "let m: Map<string, Set<T>>;"),
    changes: [
      ["comparison@1:3", "a < b"], ["arithmetic@2:3", "a - b"], ["logical@3:3", "a || b"], ["boolean@4:1", "false"],
      ["negation@5:1", "a"], ["number@6:1.1", "8"], ["number@6:1.2", "6"],
    ],
  },
  php: {
    text: lines("<?php", "$a <= $b;", "$a + $b;", "$a && $b;", "true;", "!$a;", "7;", "$a <=> $b;", "$a->b;", "$a => 1;"),
    changes: [
      ["comparison@2:4", "$a < $b;"], ["arithmetic@3:4", "$a - $b;"], ["logical@4:4", "$a || $b;"], ["boolean@5:1", "false;"],
      ["negation@6:1", "$a;"], ["number@7:1.1", "8;"], ["number@7:1.2", "6;"],
      ["number@10:7.1", "$a => 2;"], ["number@10:7.2", "$a => 0;"],
    ],
  },
  python: {
    text: lines("a <= b", "a + b", "a and b", "a or b", "True", "not a", "7", "a += b"),
    changes: [
      ["comparison@1:3", "a < b"], ["arithmetic@2:3", "a - b"], ["logical@3:3", "a or b"], ["logical@4:3", "a and b"],
      ["boolean@5:1", "False"], ["negation@6:1", "a"], ["number@7:1.1", "8"], ["number@7:1.2", "6"], ["arithmetic@8:3", "a -= b"],
    ],
  },
  tla: {
    text: lines("A == a <= b", "B == a + b", "C == a /\\ b", "D == a \\/ b", "E == TRUE", "F == ~a", "G == 7", "H == /\\ a", "     /\\ b", "     /\\ c"),
    changes: [
      ["comparison@1:8", "A == a < b"], ["arithmetic@2:8", "B == a - b"], ["logical@3:8", "C == a \\/ b"], ["logical@4:8", "D == a /\\ b"],
      ["boolean@5:6", "E == FALSE"], ["negation@6:6", "F == a"], ["number@7:6.1", "G == 8"], ["number@7:6.2", "G == 6"],
      ["condition@9:1", ""], ["logical@9:6", "     \\/ b"], ["condition@10:1", ""], ["logical@10:6", "     \\/ c"],
    ],
  },
};

for (const [language, { text, changes }] of Object.entries(FIXED_LISTS)) {
  test(`P-1.1 the rules of ${language} give exactly the listed changes`, () => {
    assert.deepEqual(made(text, language), changes);
  });
}

const NOT_CODE = {
  javascript: {
    "a line comment": "// a < b",
    "a block comment": "/* a < b\n a < b */",
    "a string": "'a < b'",
    "a string with an escaped quote": "'\\' a < b'",
    "the text of a template": "`a < b ${c} a < b`",
    "the text after a nested template": "`${`a < b ${c}`} a < b`",
    "a regular expression after return": "return /a<b/.test(x)",
    "a spaced regular expression after return": "return /a < b/.test(x)",
    "a regular expression with a slash in a class": "x = /[/] < 7/g",
    "a regular expression after the head of an if": "if (x) / < 7/.test(y)",
    "a regular expression as the default export": "export default / < 7/",
    "a regular expression that a for loop goes over": "for (const x of / < 7/.exec(y)) z()",
    "a regular expression after the body of a declared function": "function f() {} / < 7/.test(y)",
    "a regular expression on the line after a jump to a label": "a: for (;;) { break a\n/ < 7/.test(y) }",
    "a regular expression on the line after a closing brace": "type A = { a: B }\n/ < 7/.test(y)",
    "the first line that names the interpreter": "#!/usr/bin/env -S node --test",
  },
  python: {
    "a comment": "# a < b",
    "a string": "'a < b'",
    "a three-quoted string": '"""a < b\n a < b"""',
    "a three-quoted string with an escaped quote": '"""a \\""" b < c"""',
    "an f-string with a brace in a comment of its field": 'f"""{a  # } """\n} a < b"""',
    "an f-string that holds its own quotes": "f'{f(', a < b')}'",
  },
  php: {
    "a # comment": "<?php # a < b",
    "a // comment": "<?php // a < b",
    "a block comment": "<?php /* a < b ?> a < b */",
    "a string over two lines": "<?php 'a\n a < b';",
    "a double-quoted string": '<?php "a < b \\" a < b";',
    "a heredoc": "<?php <<<EOT\na < b\nEOTX a < b\n  EOT;",
    "a heredoc with its label and quotes in {$}": '<?php <<<EOT\n{$a["EOT\nEOT < 7"]} a < b\nEOT;',
    "a shell command with a backtick in {$}": '<?php `{$a["`"]} a < b`;',
    "a string with a brace and a quote in a comment of {$}": '<?php "{$a[/* } " */ $b]} a < b";',
    "a string with a quoted key in \${}": '<?php "\${a["b < 7"]} a < b";',
    "a nowdoc": "<?php <<<'EOT'\na < b\nEOT;",
    "HTML outside the tags": "a < b <?php f(); ?> a < b <?= $x ?> a < b",
    "HTML after a comment that the closing tag ends": "<?php // x ?> a < b",
  },
  tla: {
    "a line comment": "\\* a < b",
    "a nested comment": "(* (* *) a < b *)",
    "a string": 'A == "a < b"',
    "the text around the module": "a < b\n---- MODULE M ----\n====\na < b",
  },
};

for (const [language, texts] of Object.entries(NOT_CODE)) {
  for (const [place, text] of Object.entries(texts)) {
    test(`P-1.2 ${language}: no change starts inside ${place}`, () => {
      assert.deepEqual(made(text, language), []);
    });
  }
}

const STILL_CODE = [
  ["javascript", "the number between two divisions", "x / 2 / y", ["x / 3 / y", "x / 1 / y"]],
  ["javascript", "the number after two divisions", "a / b / 2", ["a / b / 3", "a / b / 1"]],
  ["javascript", "the number after a division of a call and an index", "f(x) / y[i] / 2", ["f(x) / y[i] / 3", "f(x) / y[i] / 1"]],
  ["javascript", "the number after a class expression", "a = class {} / 2 / y", ["a = class {} / 3 / y", "a = class {} / 1 / y"]],
  ["javascript", "the number after a variable named of in a for loop", "for (let of = a; of / 2 / y;) b()", ["for (let of = a; of / 3 / y;) b()", "for (let of = a; of / 1 / y;) b()"]],
  ["typescript", "the number after a function expression with an object as its return type", "a = function(): { b: C } {} / 2 / y", ["a = function(): { b: C } {} / 3 / y", "a = function(): { b: C } {} / 1 / y"]],
  ["javascript", "the comparison inside ${} of a template", "`a < b ${a < b} a < b`", ["`a < b ${a <= b} a < b`"]],
  ["javascript", "the code after an object inside ${}", "`${{ a }} < 7` && b", ["`${{ a }} < 7` || b"]],
  ["javascript", "the code after a comment and a string", "/* 1 */ '2' < b // 3", ["/* 1 */ '2' <= b // 3"]],
  ["python", "the code after a three-quoted string", '"""1""" < b # 2', ['"""1""" <= b # 2']],
  ["python", "the code after an f-string with a quote in its format", "f\"{x:'>1}\" < b", ["f\"{x:'>1}\" <= b"]],
  ["php", "an attribute, which # does not hide", "<?php #[A(0)]", ["<?php #[A(1)]"]],
  ["php", "the code behind the end of a heredoc", "<?php f(<<<EOT\n1\n EOT, $a < $b);", [" EOT, $a <= $b);"]],
  ["php", "the code after an escaped brace and a nowdoc that opens one", "<?php \"\\{$a\" . <<<'EOT'\n{$a[\"\nEOT . ($a < $b);", ["EOT . ($a <= $b);"]],
  ["php", "the code in a short echo tag", "1 <?= $a < $b ?> 2", ["1 <?= $a <= $b ?> 2"]],
  ["tla", "the code after a nested comment", "A == (* (* 1 *) 2 *) a < b", ["A == (* (* 1 *) 2 *) a <= b"]],
];

for (const [language, place, text, expected] of STILL_CODE) {
  test(`P-1.2 ${language}: ${place} is changed`, () => {
    assert.deepEqual(changedLines(text, language), expected);
  });
}

const SAMPLE = lines("if (a < 1 && b) {", "  c = a + 2;", "  return !d || true;", "}", "x = y >= 3 ? 4 : 5;");

test("P-1.3 the same text gives the same list, in file order", () => {
  const first = mutationsOf(SAMPLE, "javascript");
  assert.deepEqual(mutationsOf(SAMPLE, "javascript"), first);
  assert.ok(first.length > 6);
  assert.deepEqual(first.map(({ start }) => start), first.map(({ start }) => start).sort((a, b) => a - b));
  assert.equal(new Set(first.map(({ id }) => id)).size, first.length);
});

test("P-1.3 a seed gives one order, which starts with one change of each kind", () => {
  const changes = mutationsOf(SAMPLE, "javascript");
  const given = structuredClone(changes);
  const order = orderOf(changes, "seed");
  assert.deepEqual(orderOf(changes, "seed"), order);
  assert.deepEqual(changes, given);

  const kinds = new Set(changes.map(({ kind }) => kind));
  assert.deepEqual([...kinds].sort(), ["arithmetic", "boolean", "comparison", "logical", "negation", "number"]);
  assert.deepEqual(new Set(order.slice(0, kinds.size).map(({ kind }) => kind)), kinds);

  const ids = (list) => list.map(({ id }) => id);
  assert.deepEqual(ids(order).sort(), ids(changes).sort());
  const orders = ["seed", "a", "b", "c", "d"].map((seed) => ids(orderOf(changes, seed)).join(" "));
  assert.ok(new Set(orders).size > 1);
});

test("P-1.3 with lines only the changes of those lines come back, with the ids of the whole list", () => {
  const all = mutationsOf(SAMPLE, "javascript");
  const some = mutationsOf(SAMPLE, "javascript", { lines: new Set([5]) });
  assert.deepEqual(some.map(({ id }) => id), ["comparison@5:7", "number@5:10.1", "number@5:10.2", "number@5:14.1", "number@5:14.2", "number@5:18.1", "number@5:18.2"]);
  assert.deepEqual(some, all.filter(({ line }) => line === 5));
  assert.deepEqual(mutationsOf(SAMPLE, "javascript", { lines: new Set() }), []);
});

const VALUE_ENDS = {
  javascript: [
    "x = {}", "x = { f() {} }", "x = function () {}", "x = async function () {}", "x = class { a() {} }", "x = `${{ a }}`", "a: b", "x = c ? {} : {}",
    "import('a')", "import.meta", "'use strict'", "x = a.return", "x = { if: a }.if", "async(a)", "x = <p>a</p>", "x = y => ({})", "export default {}",
  ],
  typescript: ["x = a as { b: C }", "x = a as const", "x = a!", "x = f<A>(b)", "x = function (): { b: C } {}", "let a: { b: C } = {}", "x = a ? (b): C => {} : d"],
};
const VALUE_NEVER_ENDS = {
  javascript: [
    "function f() {}", "async function f() {}", "class A {}", "export default class {}", "x = () => {}", "{ a }", "a: {}", "if (a) {} else {}", "do {} while (a)",
    "switch (a) { case b: c }", "try {} catch {}", "let a", "let a = b, c", "import a from 'b' with { type: 'json' }", "export { a }", "export * from 'b'", "import a\nfrom 'b'",
    "debugger", "a: for (;;) { continue a }", "x = { a: 1 };",
  ],
  typescript: [
    "type A = { b: C }", "type A<T> = B<T>", "interface A { b: C }", "enum A { B }", "declare const a: B", "declare function f(): { a: B }", "let a: { b: C }",
    "function f(): () => void {}", "x = (a: B): { c: D } => {}", "let a = (): B => {}, c", "namespace A {}", "abstract class A<T> extends B<T> {}", "import type { A } from 'b'",
  ],
};

for (const [language, texts] of Object.entries(VALUE_ENDS)) {
  for (const text of texts) {
    test(`P-1.2 ${language}: a / on the line after ${JSON.stringify(text)} divides`, () => {
      assert.deepEqual(changedLines(`${text}\n/ 2 / y`, language).slice(-2), ["/ 3 / y", "/ 1 / y"]);
    });
  }
}
for (const [language, texts] of Object.entries(VALUE_NEVER_ENDS)) {
  for (const text of texts) {
    test(`P-1.2 ${language}: a / on the line after ${JSON.stringify(text)} opens a regular expression`, () => {
      const source = `${text}\n/ < 7/.test(y) && z`;
      const line = source.split("\n").length;
      assert.deepEqual(mutationsOf(source, language, { lines: [line] }).map(({ after }) => after), ["/ < 7/.test(y) || z"]);
    });
  }
}

const SCRIPT_PLACES = [
  ["javascript", "await is a word before an operand in an async function", "async function f() { await / < 7/.exec(a) }", []],
  ["javascript", "await is a name in the function inside one", "async () => { function f(await) { return await / 2 / a } }", ["3", "1"].map((n) => `async () => { function f(await) { return await / ${n} / a } }`)],
  ["javascript", "the text and the attributes of JSX", "x = <p a='7 < 2' b-c>7 > {a < b} it's <b.c/> 7</p>", ["x = <p a='7 < 2' b-c>7 > {a <= b} it's <b.c/> 7</p>"]],
  ["javascript", "JSX inside the code of JSX", "x = <>7{a && <p b={c < d}>7 /* </p>}7</>", ["x = <>7{a || <p b={c < d}>7 /* </p>}7</>", "x = <>7{a && <p b={c <= d}>7 /* </p>}7</>"]],
  ["javascript", "the code after JSX", "x = <p>'</p> < 7", ["x = <p>'</p> <= 7", "x = <p>'</p> < 8", "x = <p>'</p> < 6"]],
  ["typescript", "the brackets of type parameters", "x = < T extends A >(a: T) => a < b", ["x = < T extends A >(a: T) => a <= b"]],
  ["typescript", "the brackets of a type assertion", "x = < A >b < c", ["x = < A >b <= c"]],
  ["typescript", "the brackets of type arguments", "let a: Map<A, B> = b < c", ["let a: Map<A, B> = b <= c"]],
  ["typescript", "two comparisons that look like type arguments", "f(a < b, c > d)", ["f(a <= b, c > d)", "f(a < b, c >= d)"]],
  ["javascript", "a line that cannot be told apart", "x = / < 7\ny < z", ["y <= z"]],
];

for (const [language, place, text, expected] of SCRIPT_PLACES) {
  test(`P-1.2 ${language}: ${place}`, () => {
    assert.deepEqual(changedLines(text, language), expected);
  });
}

test("P-1.2 javascript: yield is a word before an operand in a generator, and a name in the function inside one", () => {
  const changed = (text) => mutationsOf(text, "javascript", { lines: [2] }).map(({ after }) => after);
  assert.deepEqual(changed("x = { *f() {\nyield / < 7/ } }"), []);
  assert.deepEqual(changed("function* f() { function g(yield) {\nreturn yield / 2 / a } }"), ["return yield / 3 / a } }", "return yield / 1 / a } }"]);
});

test("P-1.4 the first bullet stays, the second is swapped and dropped, and an action that changes nothing is left alone", () => {
  const text = lines("Init == /\\ a = 0", "        /\\ b = 0", "Done == a = 1 /\\ UNCHANGED vars", "");
  assert.deepEqual(made(text, "tla"), [
    ["comparison@1:14", "Init == /\\ a # 0"],
    ["number@1:16", "Init == /\\ a = 1"],
    ["condition@2:1", ""],
    ["logical@2:9", "        \\/ b = 0"],
    ["comparison@2:14", "        /\\ b # 0"],
    ["number@2:16", "        /\\ b = 1"],
  ]);
});

test("P-1.4 a first bullet on a line of its own, after a comment or inside another list is neither swapped nor dropped", () => {
  const text = lines("A ==", "  \\* why", "  /\\ a", "  /\\ \\/ b", "     \\/ c", "  /\\ d =>", "       /\\ e");
  assert.deepEqual(mutationsOf(text, "tla").map(({ id }) => id), ["logical@4:3", "logical@5:6", "logical@6:3"]);
});

const listChanges = (...text) => mutationsOf(lines(...text), "tla").filter(({ kind }) => kind === "condition" || kind === "logical").map(({ id }) => id);

test("P-1.4 a list ends at what stands in its column or left of it, and at what closes something around it", () => {
  assert.deepEqual(listChanges("A == IF /\\ a", "        /\\ b", "     THEN /\\ c", "          /\\ d", "     ELSE e"), ["condition@2:1", "logical@2:9", "condition@4:1", "logical@4:11"]);
  assert.deepEqual(listChanges("A == F(/\\ a", "       /\\ b,", "       /\\ c", "       /\\ d)"), ["logical@2:8", "logical@4:8"]);
  assert.deepEqual(listChanges("A == /\\ a", "     /\\ b", "  \\/ c"), ["condition@2:1", "logical@2:6", "logical@3:3"]);
  assert.deepEqual(listChanges("A == LET x == /\\ a", "              /\\ b", "         y == /\\ c", "     IN /\\ x", "        /\\ y"), ["condition@2:1", "logical@2:15", "condition@5:1", "logical@5:9"]);
});

test("P-1.4 a comment between bullets does not end their list, and a tab reaches to the next multiple of eight", () => {
  assert.deepEqual(listChanges("A ==", "  /\\ a", "\\* why", "  /\\ b \\* what", "  /\\ c"), ["condition@4:1", "logical@4:3", "condition@5:1", "logical@5:3"]);
  assert.deepEqual(listChanges("A ==", "\t/\\ a", "        /\\ b"), ["condition@3:1", "logical@3:9"]);
});

const MODULE = ["---- MODULE M ----", "EXTENDS Naturals", "VARIABLES a,", "  b", "vars == <<a, b>>"];
const changedDefinition = (...definition) => mutationsOf(lines(...MODULE, ...definition, "===="), "tla").length > 0;

test("P-1.4 a definition is left alone only when UNCHANGED of every variable is all it does", () => {
  assert.equal(changedDefinition("Done ==", "  /\\ a = 1", "  /\\ UNCHANGED vars"), false);
  assert.equal(changedDefinition("Done == a = 1 /\\ UNCHANGED <<a, b>>"), false);
  assert.equal(changedDefinition("Done == /\\ a = 1", "        /\\ UNCHANGED a", "        /\\ UNCHANGED b"), false);
  assert.equal(changedDefinition("Done == (a = 1 \\/ b = 1) /\\ UNCHANGED vars"), false);
  assert.equal(changedDefinition("Done == IF a = 1 THEN UNCHANGED vars ELSE UNCHANGED <<b, a>>"), false);
  assert.equal(changedDefinition("Done == CASE a = 1 -> UNCHANGED vars [] OTHER -> UNCHANGED vars"), false);
  assert.equal(changedDefinition("Done == \\E x \\in {1} : a = x /\\ UNCHANGED vars"), false);
  assert.equal(changedDefinition("Done == LET stay == UNCHANGED vars IN a = 1 /\\ stay"), false);
  assert.equal(changedDefinition("Step == IF a = 1 THEN UNCHANGED vars ELSE b' = 1"), true);
  assert.equal(changedDefinition("Step == a = 1 => UNCHANGED vars"), true);
  assert.equal(changedDefinition("Step == \\A x \\in {1} : a = x /\\ UNCHANGED vars"), true);
  assert.equal(changedDefinition("Step == a = 1 /\\ [][UNCHANGED vars]_vars"), true);
  assert.equal(changedDefinition("Step == a = 1 /\\ UNCHANGED <<a + b>>"), true);
  assert.equal(changedDefinition("Wait == a = 1 /\\ UNCHANGED a"), true);
  assert.equal(changedDefinition("Step == a' = 1 /\\ UNCHANGED b"), true);
});

test("P-1.4 a next-state definition that holds the idle action beside a real one is changed", () => {
  const text = lines(...MODULE, "Step == a' = b /\\ b' = a", "Next == Step \\/ UNCHANGED vars", "====");
  assert.ok(changedLines(text, "tla").includes("Next == Step /\\ UNCHANGED vars"));
  const fromAnotherModule = lines("---- MODULE N ----", "EXTENDS M", "Next == Step \\/ UNCHANGED vars", "====");
  assert.deepEqual(changedLines(fromAnotherModule, "tla"), ["Next == Step /\\ UNCHANGED vars"]);
});

test("a change names its place and its text, and applyMutation makes it", () => {
  const text = lines("x;", "if (a <= b) y;", "z;");
  const [change, ...others] = mutationsOf(text, "javascript");
  assert.deepEqual(others, []);
  assert.deepEqual(change, {
    id: "comparison@2:7", kind: "comparison", line: 2, column: 7, start: 9, end: 11,
    original: "<=", replacement: "<", before: "if (a <= b) y;", after: "if (a < b) y;",
  });
  assert.equal(applyMutation(text, change), lines("x;", "if (a < b) y;", "z;"));
});

test("a dropped condition takes its whole line with it, whatever ends that line", () => {
  const dropped = (text) => applyMutation(text, mutationsOf(text, "tla").find(({ kind }) => kind === "condition"));
  assert.equal(dropped("A == /\\ a\n     /\\ b\n     /\\ c\n"), "A == /\\ a\n     /\\ c\n");
  assert.equal(dropped("A == /\\ a\r\n     /\\ b\r\n     /\\ c\r\n"), "A == /\\ a\r\n     /\\ c\r\n");
  assert.equal(dropped("A == /\\ a\n     /\\ b"), "A == /\\ a\n");
});

test("a condition is dropped only when its whole item is on its line and nothing else is", () => {
  const conditions = (...text) => mutationsOf(lines(...text), "tla").filter(({ kind }) => kind === "condition").map(({ line }) => line);
  assert.deepEqual(conditions("A == (/\\ a", "      /\\ b)"), []);
  assert.deepEqual(conditions("A == /\\ a", "     /\\ b = {c,", "            d}", "     /\\ e"), [4]);
  assert.deepEqual(conditions("A == /\\ a", "     /\\ \\E x \\in b :", "          /\\ c", "          /\\ d"), [4]);
});

test("a condition whose line opens a comment that runs on is not dropped", () => {
  const kinds = mutationsOf("A == /\\ a\n     /\\ b (* c\n d *)\n", "tla").map(({ kind }) => kind);
  assert.deepEqual(kinds, ["logical"]);
});

test("a + beside a string joins text and is not changed", () => {
  assert.deepEqual(made("a + 'x' + b", "javascript"), []);
  assert.deepEqual(changedLines("a + 'x'.length", "javascript"), ["a - 'x'.length"]);
});

test("languageOf knows the files the rules can change", () => {
  const known = {
    javascript: ["a.js", "a.mjs", "a.cjs", "a.jsx"], typescript: ["a.ts", "a.mts", "a.cts", "src/a.test.tsx"],
    php: ["a.php"], python: ["a.py"], tla: ["a.tla"],
  };
  for (const [language, files] of Object.entries(known)) {
    for (const file of files) assert.equal(languageOf(file), language, file);
  }
  for (const file of ["a.rs", "a.json", "a.cfg", "Makefile", "a.js.map", "php"]) assert.equal(languageOf(file), null, file);
});

test("a language without rules is refused", () => {
  assert.throws(() => mutationsOf("a < b", null), /no mutation rules/);
});
