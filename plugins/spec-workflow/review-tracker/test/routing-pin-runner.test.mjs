// The pin runner's own suite (plan step 1, IC-7). Cases C-1 to C-12; `node test/routing-pins.mjs --self` credits each one, so
// the case list is fixed. Every case is a top-level test named with its id and ends with pinRan(t, "C-n").
// Each case writes a real fixture file to a temp directory, runs the real runner on it in a real node child and reads the
// runner's exit code and output. Expected values come from the plan: AC-5 holds P-5.1 to P-5.18 (18 pins).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pinRan } from "./routing-pins.mjs";

// The runner needs Node 24 (KI-8); the ordinary suite also runs on Node 22 and 23, where these cases are skipped. On Node 24 and
// later nothing is skipped (IC-6 rule 2 counts a skipped test as a failure).
const SKIP = Number(process.versions.node.split(".")[0]) < 24 ? "pin runner needs Node 24 (KI-8)" : false;
const RUNNER = fileURLToPath(new URL("./routing-pins.mjs", import.meta.url));
const IMPORT = `import { test } from "node:test";\nimport { pinRan } from ${JSON.stringify(pathToFileURL(RUNNER).href)};\n`;
const AC5 = Array.from({ length: 18 }, (_, i) => `P-5.${i + 1}`);

// A conforming top-level pin test; `opts` is the options argument source (e.g. `{ skip: true }, `).
const pinTest = (id, { opts = "", call = true } = {}) =>
  `test(${JSON.stringify(`${id} x`)}, ${opts}(t) => { ${call ? `pinRan(t, ${JSON.stringify(id)});` : ""} });\n`;
const conforming = (ids, per = {}) => IMPORT + ids.map((id) => (id in per ? per[id] : pinTest(id))).join("");

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "routing-pin-runner-test-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Runs the runner as a child. NODE_TEST_CONTEXT stays set so the nested case (a runner started from inside node --test) is
// always the one under test.
function runner(args) {
  const env = { ...process.env, NODE_TEST_CONTEXT: "child-v8" };
  delete env.ROUTING_PIN_LOG;
  const r = spawnSync(process.execPath, [RUNNER, ...args], { encoding: "utf8", env });
  assert.equal(r.error, undefined);
  return { status: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}

const lines = (out) => out.split("\n").filter(Boolean);
const credited = (out) => lines(out).filter((l) => / credited$/.test(l)).map((l) => l.split(" ")[0]);
const failed = (out) => lines(out).filter((l) => / FAILED rule /.test(l)).map((l) => l.split(" ")[0]);

function runAc5(dir, src) {
  const file = join(dir, "fixture.test.mjs");
  writeFileSync(file, src);
  return runner(["AC-5", "--file", file]);
}

test("C-1 a conforming file credits every pin", { skip: SKIP }, (t) => {
  withDir((dir) => {
    const r = runAc5(dir, conforming(AC5));
    assert.equal(r.status, 0, r.all);
    assert.deepEqual(credited(r.out), AC5, r.all);
    assert.deepEqual(failed(r.out), [], r.all);
  });
  pinRan(t, "C-1");
});

test("C-2 the child exits non-zero with every test passing", { skip: SKIP }, (t) => {
  withDir((dir) => {
    const src = `process.on("exit", () => { process.exitCode = 3; });\n${conforming(AC5)}`;
    const r = runAc5(dir, src);
    assert.equal(r.status, 1, r.all);
    assert.deepEqual(credited(r.out), [], r.all);
    assert.deepEqual(failed(r.out), AC5, r.all);
    assert.match(r.out, /P-5\.1 FAILED rule 1:/);
  });
  pinRan(t, "C-2");
});

test("C-3 a failing pin test", { skip: SKIP }, (t) => {
  withDir((dir) => {
    const per = { "P-5.3": `test("P-5.3 x", () => { throw new Error("boom"); });\n` };
    const r = runAc5(dir, conforming(AC5, per));
    assert.equal(r.status, 1, r.all);
    assert.deepEqual(credited(r.out), [], r.all);
    assert.match(r.out, /P-5\.3 FAILED rule 1:/); // a failing test makes node exit non-zero, which rule 1 reads first
  });
  pinRan(t, "C-3");
});

test("C-4 a skipped pin test", { skip: SKIP }, (t) => {
  withDir((dir) => {
    const r = runAc5(dir, conforming(AC5, { "P-5.3": pinTest("P-5.3", { opts: "{ skip: true }, " }) }));
    assert.equal(r.status, 1, r.all);
    assert.deepEqual(credited(r.out), [], r.all);
    assert.match(r.out, /P-5\.3 FAILED rule 2:/);
  });
  pinRan(t, "C-4");
});

test("C-5 a todo pin test", { skip: SKIP }, (t) => {
  withDir((dir) => {
    const r = runAc5(dir, conforming(AC5, { "P-5.3": pinTest("P-5.3", { opts: "{ todo: true }, " }) }));
    assert.equal(r.status, 1, r.all);
    assert.deepEqual(credited(r.out), [], r.all);
    assert.match(r.out, /P-5\.3 FAILED rule 2:/);
  });
  pinRan(t, "C-5");
});

test("C-6 a missing pin", { skip: SKIP }, (t) => {
  withDir((dir) => {
    const r = runAc5(dir, conforming(AC5.filter((id) => id !== "P-5.3")));
    assert.equal(r.status, 1, r.all);
    assert.deepEqual(failed(r.out), ["P-5.3"], r.all);
    assert.match(r.out, /P-5\.3 FAILED rule 3:/);
    assert.deepEqual(credited(r.out), [], r.all); // IC-6: nothing is credited when any rule fails
  });
  pinRan(t, "C-6");
});

test("C-7 two top-level tests titled with the same pin", { skip: SKIP }, (t) => {
  withDir((dir) => {
    const r = runAc5(dir, conforming(AC5, { "P-5.3": pinTest("P-5.3") + pinTest("P-5.3") }));
    assert.equal(r.status, 1, r.all);
    assert.deepEqual(failed(r.out), ["P-5.3"], r.all);
    assert.match(r.out, /P-5\.3 FAILED rule 3:/);
    // P-5.1 is a prefix of P-5.10 to P-5.18, but "P-5.1 " is not: only P-5.3 fails its rule, and nothing is credited.
    assert.deepEqual(credited(r.out), [], r.all);
  });
  pinRan(t, "C-7");
});

test("C-8 a conforming test whose body never calls pinRan", { skip: SKIP }, (t) => {
  withDir((dir) => {
    const r = runAc5(dir, conforming(AC5, { "P-5.3": pinTest("P-5.3", { call: false }) }));
    assert.equal(r.status, 1, r.all);
    assert.deepEqual(failed(r.out), ["P-5.3"], r.all);
    assert.match(r.out, /P-5\.3 FAILED rule 4:/);
    assert.deepEqual(credited(r.out), [], r.all);
  });
  pinRan(t, "C-8");
});

const reproSrc = (name, { marker = true } = {}) =>
  `import { test } from "node:test";\nimport { pinRan } from ${JSON.stringify(pathToFileURL(RUNNER).href)};\n` +
  `test("repro", (t) => { ${marker ? `pinRan(t, "R:${name}");` : ""} });\n`;

test("C-9 --repros with a missing file", { skip: SKIP }, (t) => {
  withDir((dir) => {
    const good = join(dir, "routing-repro-good.test.mjs");
    writeFileSync(good, reproSrc("routing-repro-good"));
    const control = runner(["--repros", good]);
    assert.equal(control.status, 0, control.all);
    const missing = join(dir, "routing-repro-gone.test.mjs");
    const r = runner(["--repros", good, missing]);
    assert.equal(r.status, 1, r.all);
    assert.match(r.out, /routing-repro-gone\.test\.mjs/);
    assert.match(r.out, /does not exist/);
  });
  pinRan(t, "C-9");
});

test("C-10 --repros with an empty file", { skip: SKIP }, (t) => {
  withDir((dir) => {
    const empty = join(dir, "routing-repro-empty.test.mjs");
    writeFileSync(empty, "");
    const r = runner(["--repros", empty]);
    assert.equal(r.status, 1, r.all);
    assert.match(r.out, /routing-repro-empty\.test\.mjs/);
  });
  pinRan(t, "C-10");
});

test("C-11 --repros with a file holding one unmarked test", { skip: SKIP }, (t) => {
  withDir((dir) => {
    const unmarked = join(dir, "routing-repro-unmarked.test.mjs");
    writeFileSync(unmarked, reproSrc("routing-repro-unmarked", { marker: false }));
    const r = runner(["--repros", unmarked]);
    assert.equal(r.status, 1, r.all);
    assert.match(r.out, /routing-repro-unmarked\.test\.mjs/);
    assert.match(r.out, /marker R:routing-repro-unmarked logged 0 times for 1/);
  });
  pinRan(t, "C-11");
});

test("C-12 an AC with no inventory entry, an empty entry, a wrong prefix and a missing last pin are each refused", { skip: SKIP }, (t) => {
  withDir((dir) => {
    const file = join(dir, "fixture.test.mjs");
    writeFileSync(file, conforming(AC5));
    const inv = (obj) => {
      const p = join(dir, `inv-${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(p, JSON.stringify(obj));
      return p;
    };
    const refused = (args, pattern) => {
      const r = runner(args);
      assert.equal(r.status, 1, r.all);
      assert.match(r.out, pattern, r.all);
      assert.deepEqual(credited(r.out), [], r.all); // refused before any child ran
    };
    // no inventory entry: an AC the plan does not have, and an AC dropped from a supplied inventory
    refused(["AC-99", "--file", file], /^refused: AC-99 has no inventory entry/);
    refused(["AC-5", "--file", file, "--inventory", inv({ 4: ["P-4.1", "P-4.2", "P-4.3"] })], /^refused: AC-5 has no inventory entry/);
    // an empty entry
    refused(["AC-5", "--file", file, "--inventory", inv({ 5: [] })], /^refused: AC-5 has an empty inventory entry/);
    // an id with the wrong AC prefix
    refused(["AC-5", "--file", file, "--inventory", inv({ 5: [...AC5.slice(0, 2), "P-6.3", ...AC5.slice(3)] })], /^refused: AC-5 inventory id "P-6\.3" does not start with P-5\./);
    // one pin short of its PIN_COUNTS entry (the last pin dropped)
    refused(["AC-5", "--file", file, "--inventory", inv({ 5: AC5.slice(0, 17) })], /^refused: AC-5 inventory (holds 17 pins, PIN_COUNTS says 18|is not P-5\.1 to P-5\.18)/);
    // control: the full inventory is accepted
    const ok = runner(["AC-5", "--file", file, "--inventory", inv({ 5: AC5 })]);
    assert.equal(ok.status, 0, ok.all);
  });
  pinRan(t, "C-12");
});
