// test/helpers/expect-tests.mjs, the pin wrapper of every AC check: it passes only when each listed pin id has exactly one test that
// ran and passed. Each case spawns the wrapper as the AC checks do, on a fixture file in a temp directory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import cp from "node:child_process";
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

  await t.test("(k) a subtest of the pin's test, or a passing test, is skipped, todo or not ok under whatever name", () => {
    for (const body of [
      'test("X-1 a", async (t) => { await t.test("sub", { skip: true }, () => {}); });\n',
      'test("X-1 a", async (t) => { await t.test("sub", { todo: true }, () => {}); });\n',
      'test("X-1 a", async (t) => { await t.test("sub", { todo: true }, () => { throw new Error("no"); }); });\n',
      'test("X-1 a", async (t) => { await t.test("sub", async (t2) => { await t2.test("deep", { skip: true }, () => {}); }); });\n',
      'describe("outer", () => { test("X-1 a", () => {}); test("X-1 b", { skip: true }, () => {}); });\n',
    ]) {
      const r = wrap(head + body, ["X-1"]);
      assert.equal(r.code, 1, body + r.out);
      assert.match(r.out, /missing or failing: X-1\n$/, body);
    }
    // the same subtest, passing, is fine
    const ok = wrap(head + 'test("X-1 a", async (t) => { await t.test("sub", () => {}); });\n', ["X-1"]);
    assert.equal(ok.code, 0, ok.out + ok.err);
  });
});

// ---- exact names: the wrapper judges from the runner's structured events, never from names rebuilt out of TAP text.
// (Not pins: P-1.3 is the one test of its pin; these cover the names and the fail-closed paths an audit found.)

const wrapIn = (source, ids) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "expect-tests-names-")));
  try {
    const file = path.join(dir, "f.test.mjs");
    fs.writeFileSync(file, source);
    const r = spawnSync(process.execPath, [WRAPPER, file, ...ids], { encoding: "utf8", env: childEnv() });
    return { code: r.status, out: r.stdout, err: r.stderr };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
const ODD = ["\r", "\t", "\n", " ", " ", "\u0085", " ", " ", "  ", "#", " # SKIP", "\\", "\\#"];

test("P-1.7 the wrapper judges exact names from the runner's events: odd characters, separators and look-alikes", async (t) => {
await t.test("a skipped or failing duplicate of a pin fails the run whatever characters its name holds", () => {
  for (const odd of ODD) {
    for (const how of ["{ skip: true }, () => {}", "{ todo: true }, () => {}", "() => { throw new Error('no'); }"]) {
      const src = `import { test } from "node:test";\ntest("X-1 a", () => {});\ntest(${JSON.stringify(`X-1 ${odd}x${odd}`)}, ${how});\n`;
      const r = wrapIn(src, ["X-1"]);
      assert.equal(r.code, 1, JSON.stringify(odd) + how + r.out);
      assert.match(r.out, /missing or failing: X-1\n$/, JSON.stringify(odd));
    }
    // (a2) a second passing test whose name starts with the pin id also fails the run: two tests belong to the pin
    const twin = wrapIn(`import { test } from "node:test";\ntest("X-1 a", () => {});\ntest(${JSON.stringify(`X-1 ${odd}x${odd}`)}, () => {});\n`, ["X-1"]);
    assert.equal(twin.code, 1, JSON.stringify(odd) + twin.out);
    assert.match(twin.out, /missing or failing: X-1\n$/, JSON.stringify(odd));
    // the name ends at the separator itself, plus the odd character
    const tail = wrapIn(`import { test } from "node:test";\ntest("X-1 a", () => {});\ntest(${JSON.stringify(`X-1 ${odd}`)}, { skip: true }, () => {});\n`, ["X-1"]);
    assert.equal(tail.code, 1, JSON.stringify(odd) + tail.out);
  }
});

await t.test("a pin whose one passing test has such characters in its name passes, and one nested under a describe too", () => {
  for (const odd of ODD) {
    const name = JSON.stringify(`X-1 a${odd}b${odd}`);
    const flat = wrapIn(`import { test } from "node:test";\ntest(${name}, () => {});\n`, ["X-1"]);
    assert.equal(flat.code, 0, JSON.stringify(odd) + flat.out + flat.err);
    const nested = wrapIn(`import { test, describe } from "node:test";\ndescribe("outer", () => { test(${name}, () => {}); });\n`, ["X-1"]);
    assert.equal(nested.code, 0, JSON.stringify(odd) + nested.out + nested.err);
  }
});

await t.test("a name that only looks like the pin once text is normalized does not belong to it", () => {
  // "X-1 a" or "X-1\ta" is not "X-1 a": the passing test does not count, so the pin is missing
  for (const sep of [" ", "\t", " ", "\r", "\u0085"]) {
    const r = wrapIn(`import { test } from "node:test";\ntest(${JSON.stringify(`X-1${sep}a`)}, () => {});\n`, ["X-1"]);
    assert.equal(r.code, 1, JSON.stringify(sep) + r.out);
  }
});

await t.test("a skipped entry whose name ends at the pin separator fails the run (was expect-tests-trailing-space)", () => {
  const r = wrapIn('import { test } from "node:test";\ntest("X-1 passing", () => {});\ntest("X-1 ", { skip: true }, () => {});\n', ["X-1"]);
  assert.match(r.out, /^ok \d+ - X-1 {2}# SKIP$/m);
  assert.equal(r.code, 1, r.out + r.err);
});

await t.test("a skipped duplicate with a Unicode line separator in its name fails the run (was expect-tests-unicode-separator)", () => {
  const r = wrapIn('import { test } from "node:test";\ntest("X-1 passing", () => {});\ntest("X-1 skipped\\u2028suffix", { skip: true }, () => {});\n', ["X-1"]);
  assert.ok(r.out.includes("X-1 skipped\u2028suffix # SKIP"), r.out);
  assert.equal(r.code, 1, r.out + r.err);
});
});

test("P-1.6 the wrapper fails closed when its events cannot be trusted or carry a status it does not know", async (t) => {
  await t.test("the event file is missing, unparsable or cut short, or disagrees with the TAP count", async () => {
  const { expectTests } = await import("./helpers/expect-tests.mjs");
  const TAP = "TAP version 13\n# Subtest: X-1 a\nok 1 - X-1 a\n  ---\n  duration_ms: 1\n  type: 'test'\n  ...\n1..1\n";
  const KEYS = ["name", "nesting", "testNumber", "details", "line", "column", "file"];
  const pass = JSON.stringify({ event: "test:pass", name: "X-1 a", nesting: 0, type: "test", skip: false, todo: false, keys: KEYS });
  const end = JSON.stringify({ event: "end" });
  const run = (events, tap = TAP) => {
    const orig = cp.spawnSync;
    cp.spawnSync = (cmd, args) => {
      const dest = args.filter((a) => a.startsWith("--test-reporter-destination=")).map((a) => a.slice("--test-reporter-destination=".length)).find((d) => d !== "stdout");
      if (events !== null) fs.writeFileSync(dest, events);
      return { status: 0, stdout: Buffer.from(tap), stderr: Buffer.alloc(0) };
    };
    const out = [];
    try {
      return { code: expectTests({ argv: ["f.test.mjs", "X-1"], stdout: { write: (s) => out.push(String(s)) }, stderr: { write() {} } }), out: out.join("") };
    } finally {
      cp.spawnSync = orig;
    }
  };
  assert.equal(run(`${pass}\n${end}\n`).code, 0, "the well-formed case passes");
  for (const [label, events, tap] of [
    ["missing", null],
    ["empty", ""],
    ["no end marker", `${pass}\n`],
    ["no trailing newline", `${pass}\n${end}`],
    ["not JSON", `${pass}\n{oops\n${end}\n`],
    ["a line after the end", `${pass}\n${end}\n${pass}\n`],
    ["no type", `${JSON.stringify({ event: "test:pass", name: "X-1 a" })}\n${end}\n`],
    ["no name", `${JSON.stringify({ event: "test:pass", type: "test" })}\n${end}\n`],
    ["no field list", `${JSON.stringify({ event: "test:pass", name: "X-1 a", nesting: 0, type: "test", skip: false, todo: false })}\n${end}\n`],
    ["an unknown field", `${JSON.stringify({ event: "test:pass", name: "X-1 a", nesting: 0, type: "test", skip: false, todo: false, keys: [...KEYS, "futureStatus"] })}\n${end}\n`],
    ["fewer events than TAP entries", `${end}\n`],
    ["more events than TAP entries", `${pass}\n${JSON.stringify({ event: "test:pass", name: "X-1 b", nesting: 0, type: "test", skip: true, todo: false, keys: [...KEYS, "skip"] })}\n${end}\n`],
    ["TAP says not ok, the events say passed", `${pass}\n${end}\n`, TAP.replace("ok 1 - X-1 a", "not ok 1 - X-1 a")],
  ]) {
    const r = run(events, tap);
    assert.equal(r.code, 1, label + r.out);
    assert.match(r.out, /missing or failing: X-1;/, label);
  }
  });

  await t.test("a pin whose one test is marked expectFailure fails the run, though Node reports it as passed", () => {
  for (const body of ["() => { throw new Error('x'); }", "() => {}"]) {
    const r = wrapIn(`import { test } from "node:test";\ntest("X-1 a", { expectFailure: true }, ${body});\n`, ["X-1"]);
    assert.equal(r.code, 1, body + r.out + r.err);
    assert.match(r.out, /missing or failing: X-1;/);
  }
});
});
