// test/helpers/expect-tests.mjs, the pin wrapper of every AC check: it passes only when each listed pin id has exactly one test that
// ran and passed. Each case spawns the wrapper as the AC checks do, on a fixture file in a temp directory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv, NO_TEST } from "./helpers/node-report.mjs";

const WRAPPER = path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers", "expect-tests.mjs");

test("P-1.3 expect-tests.mjs passes only when every listed pin has exactly one test that ran and passed", async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "expect-tests-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let n = 0;
  const wrap = (source, ids) => {
    const file = path.join(dir, `f${++n}.test.mjs`);
    fs.writeFileSync(file, source);
    const r = spawnSync(process.execPath, [WRAPPER, file, ...ids], { encoding: "utf8", env: childEnv() });
    return { code: r.status, out: r.stdout, err: r.stderr, file };
  };
  const head = 'import { test, describe } from "node:test";\n';

  await t.test("(a) a file that registers no test", () => {
    const r = wrap(NO_TEST, ["X-1"]);
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /expect-tests: .*missing or failing: X-1\n$/);
  });

  await t.test("(b) the pin's test is skipped, todo, or fails", () => {
    for (const body of [
      'test("X-1 a", { skip: true }, () => {});\n',
      'test("X-1 a", { todo: true }, () => {});\n',
      'test("X-1 a", { todo: true }, () => { throw new Error("no"); });\n',
      'test.todo("X-1 a");\n',
      'test("X-1 a", () => { throw new Error("no"); });\n',
    ]) {
      const r = wrap(head + body, ["X-1"]);
      assert.equal(r.code, 1, body + r.out);
      assert.match(r.out, /missing or failing: X-1\n$/);
    }
  });

  await t.test("(c) a listed id has no test with its prefix", () => {
    const r = wrap(head + 'test("X-1 a", () => {});\ntest("X-20 b", () => {});\n', ["X-1", "X-2"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /expect-tests: .*: X-1 passed; missing or failing: X-2\n$/);
  });

  await t.test("(d) the only entry with the prefix is a describe whose tests have other names", () => {
    const r = wrap(head + 'describe("X-1 suite", () => { test("inner", () => {}); });\n', ["X-1"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /missing or failing: X-1\n$/);
  });

  await t.test("(e) two tests with the prefix, one passing and one skipped", () => {
    const r = wrap(head + 'test("X-1 a", () => {});\ntest("X-1 b", { skip: true }, () => {});\n', ["X-1"]);
    assert.equal(r.code, 1, r.out);
  });

  await t.test("(f) two passing tests with the prefix", () => {
    const r = wrap(head + 'test("X-1 a", () => {});\ntest("X-1 b", () => {});\n', ["X-1"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /missing or failing: X-1\n$/);
  });

  await t.test("(g) every listed pin passes, the file has other tests", () => {
    const r = wrap(head + 'test("X-1 a", () => {});\ntest("X-2.1 b", async (t) => { await t.test("sub", () => {}); });\ntest("other", () => { throw new Error("not selected"); });\n', ["X-1", "X-2.1"]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /expect-tests: .*: X-1 X-2\.1 passed\n$/);
  });

  await t.test("(h) the pin's passing test is nested inside a describe with another name", () => {
    const r = wrap(head + 'describe("outer", () => { test("X-1 nested", () => {}); });\n', ["X-1"]);
    assert.equal(r.code, 0, r.out + r.err);
  });

  await t.test("(i) no ids is a usage error", () => {
    const r = wrap(head + 'test("X-1 a", () => {});\n', []);
    assert.equal(r.code, 2, r.out + r.err);
  });

  await t.test("(j) stdout holds the child's TAP lines unchanged, then the summary line", () => {
    const pass = wrap(head + 'test("X-1 a", () => {});\n', ["X-1"]);
    assert.equal(pass.code, 0);
    const fail = wrap(head + 'test("X-1 a", () => { throw new Error("no"); });\n', ["X-1"]);
    assert.equal(fail.code, 1);
    for (const [r, okLine, counter] of [[pass, "ok 1 - X-1 a", "# pass 1"], [fail, "not ok 1 - X-1 a", "# fail 1"]]) {
      const lines = r.out.split("\n");
      assert.equal(lines[0], "TAP version 13");
      assert.ok(lines.includes(okLine), r.out);
      const counterAt = lines.indexOf(counter);
      const summaryAt = lines.findIndex((l) => l.startsWith("expect-tests: "));
      assert.ok(counterAt >= 0 && summaryAt > counterAt, r.out);
      assert.equal(summaryAt, lines.length - 2, "the summary is the last line");
      // the relayed part is exactly what the runner itself prints for the file
      const direct = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-name-pattern=^(X-1 )", r.file], { encoding: "utf8", env: childEnv() });
      const strip = (s) => s.replace(/duration_ms: [\d.]+/g, "duration_ms: N").replace(/^# duration_ms .*$/m, "");
      assert.equal(strip(lines.slice(0, summaryAt).join("\n") + "\n"), strip(direct.stdout));
    }
  });
});
