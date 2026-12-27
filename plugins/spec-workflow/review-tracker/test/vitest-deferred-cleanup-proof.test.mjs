import assert from "node:assert/strict";
import test from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";

const file = "/repo/test/bug.test.js";
const cmd = "vitest run test/bug.test.js";
const text = " Test Files  1 failed (1)\n      Tests  1 failed (1)\n";
const cases = [
  {
    name: "cleanup rejects with an error allocated in the test",
    lines: [
      '  const closeError = new Error("connection reset while closing");',
      '  const close = () => Promise.reject(closeError);',
      '  onTestFinished(close);',
    ],
    message: "connection reset while closing",
    frames: [[3, 22]],
  },
  {
    name: "cleanup returns a detached promise",
    lines: [
      '  const closed = Promise.resolve().then(() => { throw new Error("close failed"); });',
      '  onTestFinished(() => closed);',
    ],
    message: "close failed",
    frames: [[3, 55]],
  },
  {
    name: "a then callback runs only after cleanup signals it",
    lines: [
      '  const done = Promise.withResolvers();',
      '  const close = done.promise.then(() => { throw new Error("close failed"); });',
      '  onTestFinished(() => { done.resolve(); return close; });',
    ],
    message: "close failed",
    frames: [[4, 49]],
  },
  {
    name: "a cleanup function default argument invokes a failing helper",
    lines: [
      '  const verifyClosed = () => { throw new Error("connection still open"); };',
      '  function close(status = verifyClosed()) {}',
      '  onTestFinished(() => close());',
    ],
    message: "connection still open",
    frames: [[3, 38], [4, 27], [5, 24]],
  },
  {
    name: "a cleanup method default argument fails directly",
    lines: [
      '  const handle = { close(result = JSON.parse("invalid")) {} };',
      '  onTestFinished(() => handle.close());',
    ],
    message: 'Unexpected token \'i\', "invalid" is not valid JSON',
    frames: [[3, 40], [4, 31]],
  },
];

test("P-2.1 only a test body failure verifies the test", async (t) => {
  const title = "reads an existing row";
  for (const { name, lines, message, frames } of cases) {
    await t.test(name, () => {
      const source = [
        'import { test, onTestFinished } from "vitest";',
        'test("reads an existing row", () => {',
        ...lines,
        "});",
      ].join("\n");
      // Captured from Vitest 5.1.2 with the shipped reporter.
      const row = {
        file, title, state: "fail", hooks: {}, fails: false,
        errors: [{ message, frames: frames.map(([line, column]) => ({ path: file, line, column })) }],
      };
      const vitestReport = JSON.stringify(row) + '\n{"end":true}\n';
      const result = classifyRun({ phase: "validate", cmd, exit: 1, text, file, source, vitestReport });
      assert.deepEqual([result.class, result.executed], ["unresolved", 0]);
    });
  }
});
