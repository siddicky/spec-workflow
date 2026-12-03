// The pin runner's own suite (plan step 1, IC-7). Cases C-1 to C-12; `node test/routing-pins.mjs --self` credits each one, so
// the case list is fixed. Every case is a top-level test named with its id and ends with pinRan(t, "C-n").
// IC-7: every fixture is a committed file under test/fixtures/routing-pins/; this file only spawns the real runner on one of them
// in a real node child and reads the runner's exit code and output. It registers no fixture test and writes no fixture file.
// Expected values come from the plan: AC-5 holds P-5.1 to P-5.18 (18 pins).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";

// The runner needs Node 24 (KI-8); the ordinary suite also runs on Node 22 and 23, where these cases are skipped. On Node 24 and
// later nothing is skipped (IC-6 rule 2 counts a skipped test as a failure).
const SKIP = Number(process.versions.node.split(".")[0]) < 24 ? "pin runner needs Node 24 (KI-8)" : false;
const RUNNER = fileURLToPath(new URL("./routing-pins.mjs", import.meta.url));
const fx = (name) => fileURLToPath(new URL(`./fixtures/routing-pins/${name}`, import.meta.url));
const AC5 = Array.from({ length: 18 }, (_, i) => `P-5.${i + 1}`);

// Runs the runner as a child. The child's environment holds none of the parent's pin or scenario variables; NODE_TEST_CONTEXT is
// set on purpose, so the nested case (a runner started from inside node --test) is always the one under test.
function runner(args) {
  const env = { ...process.env, NODE_TEST_CONTEXT: "child-v8" };
  delete env.ROUTING_PIN_LOG;
  delete env.ROUTING_REPRO_PIN_SCENARIO;
  const r = spawnSync(process.execPath, [RUNNER, ...args], { encoding: "utf8", env });
  assert.equal(r.error, undefined);
  return { status: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}

const lines = (out) => out.split("\n").filter(Boolean);
const credited = (out) => lines(out).filter((l) => / credited$/.test(l)).map((l) => l.split(" ")[0]);
const failed = (out) => lines(out).filter((l) => / FAILED rule /.test(l)).map((l) => l.split(" ")[0]);
const runAc5 = (fixture) => runner(["AC-5", "--file", fx(fixture)]);

test("C-1 a conforming file credits every pin", { skip: SKIP }, (t) => {
  const r = runAc5("ac5-conforming.mjs");
  assert.equal(r.status, 0, r.all);
  assert.deepEqual(credited(r.out), AC5, r.all);
  assert.deepEqual(failed(r.out), [], r.all);
  // the child's Node summary follows the per-pin lines, at column 0, so a runner adapter can count the executed tests
  const n = AC5.length;
  assert.deepEqual(lines(r.out).slice(-3), [`# tests ${n}`, `# pass ${n}`, "# fail 0"], r.all);
  pinRan(t, "C-1");
});

test("C-2 the child exits non-zero with every test passing", { skip: SKIP }, (t) => {
  const r = runAc5("ac5-exit-nonzero.mjs");
  assert.equal(r.status, 1, r.all);
  assert.deepEqual(credited(r.out), [], r.all);
  assert.deepEqual(failed(r.out), AC5, r.all);
  assert.match(r.out, /P-5\.1 FAILED rule 1: the child exited [1-9]/);
  assert.doesNotMatch(r.out, /FAILED rule [234]:/); // the run was clean apart from the exit status
  pinRan(t, "C-2");
});

test("C-3 a failing pin test", { skip: SKIP }, (t) => {
  const r = runAc5("ac5-failing.mjs");
  assert.equal(r.status, 1, r.all);
  assert.deepEqual(credited(r.out), [], r.all);
  // A failing test also makes node exit non-zero; the runner reads the summary first, so the rule reported is rule 2 and no pin reports rule 1.
  assert.deepEqual(failed(r.out), AC5, r.all);
  assert.match(r.out, /P-5\.3 FAILED rule 2: summary counts failed 1, cancelled 0, skipped 0, todo 0/);
  assert.doesNotMatch(r.out, /FAILED rule 1:/);
  pinRan(t, "C-3");
});

test("C-4 a skipped pin test", { skip: SKIP }, (t) => {
  const r = runAc5("ac5-skipped.mjs");
  assert.equal(r.status, 1, r.all);
  assert.deepEqual(credited(r.out), [], r.all);
  assert.match(r.out, /P-5\.3 FAILED rule 2: summary counts failed 0, cancelled 0, skipped 1, todo 0/);
  assert.doesNotMatch(r.out, /FAILED rule [134]:/);
  pinRan(t, "C-4");
});

test("C-5 a todo pin test", { skip: SKIP }, (t) => {
  const r = runAc5("ac5-todo.mjs");
  assert.equal(r.status, 1, r.all);
  assert.deepEqual(credited(r.out), [], r.all);
  assert.match(r.out, /P-5\.3 FAILED rule 2: summary counts failed 0, cancelled 0, skipped 0, todo 1/);
  assert.doesNotMatch(r.out, /FAILED rule [134]:/);
  pinRan(t, "C-5");
});

test("C-6 a missing pin", { skip: SKIP }, (t) => {
  const r = runAc5("ac5-missing.mjs");
  assert.equal(r.status, 1, r.all);
  assert.deepEqual(failed(r.out), ["P-5.3"], r.all);
  assert.match(r.out, /P-5\.3 FAILED rule 3:/);
  assert.deepEqual(credited(r.out), [], r.all); // IC-6: nothing is credited when any rule fails
  pinRan(t, "C-6");
});

test("C-7 two top-level tests titled with the same pin", { skip: SKIP }, (t) => {
  const r = runAc5("ac5-duplicate.mjs");
  assert.equal(r.status, 1, r.all);
  assert.deepEqual(failed(r.out), ["P-5.3"], r.all);
  assert.match(r.out, /P-5\.3 FAILED rule 3:/);
  // P-5.1 is a prefix of P-5.10 to P-5.18, but "P-5.1 " is not: only P-5.3 fails its rule, and nothing is credited.
  assert.deepEqual(credited(r.out), [], r.all);
  pinRan(t, "C-7");
});

test("C-8 a conforming test whose body never calls pinRan", { skip: SKIP }, (t) => {
  const r = runAc5("ac5-no-marker.mjs");
  assert.equal(r.status, 1, r.all);
  assert.deepEqual(failed(r.out), ["P-5.3"], r.all);
  assert.match(r.out, /P-5\.3 FAILED rule 4:/);
  assert.deepEqual(credited(r.out), [], r.all);
  pinRan(t, "C-8");
});

test("C-9 --repros with a missing file", { skip: SKIP }, (t) => {
  const good = fx("repro-good.mjs");
  const control = runner(["--repros", good]);
  assert.equal(control.status, 0, control.all);
  const r = runner(["--repros", good, fx("repro-gone.mjs")]); // no such fixture, on purpose
  assert.equal(r.status, 1, r.all);
  assert.match(r.out, /repro-gone\.mjs/);
  assert.match(r.out, /does not exist/);
  pinRan(t, "C-9");
});

test("C-10 --repros with an empty file", { skip: SKIP }, (t) => {
  const r = runner(["--repros", fx("repro-empty.mjs")]);
  assert.equal(r.status, 1, r.all);
  assert.match(r.out, /repro-empty\.mjs: no tests ran/); // only the "tests at least 1" check trips, not the marker count
  pinRan(t, "C-10");
});

test("C-11 --repros with a file holding one unmarked test", { skip: SKIP }, (t) => {
  const r = runner(["--repros", fx("repro-unmarked.mjs")]);
  assert.equal(r.status, 1, r.all);
  assert.match(r.out, /repro-unmarked\.mjs/);
  assert.match(r.out, /marker R:repro-unmarked\.mjs logged 0 times for 1/); // IC-7: the name without ".test.mjs"; this file has none
  pinRan(t, "C-11");
});

test("C-12 an AC with no inventory entry, an empty entry, a wrong prefix and a missing last pin are each refused", { skip: SKIP }, (t) => {
  const conforming = fx("ac5-conforming.mjs");
  const refused = (args, pattern) => {
    const r = runner(args);
    assert.equal(r.status, 1, r.all);
    assert.match(r.out, pattern, r.all);
    assert.deepEqual(credited(r.out), [], r.all); // refused before any child ran
  };
  const withInventory = (name) => ["AC-5", "--file", conforming, "--inventory", fx(name)];
  // no inventory entry: an AC the plan does not have, and an AC dropped from a supplied inventory
  refused(["AC-99", "--file", conforming], /^refused: AC-99 has no inventory entry/);
  refused(withInventory("inventory-no-entry.json"), /^refused: AC-5 has no inventory entry/);
  // an empty entry
  refused(withInventory("inventory-empty.json"), /^refused: AC-5 has an empty inventory entry/);
  // an id with the wrong AC prefix
  refused(withInventory("inventory-wrong-prefix.json"), /^refused: AC-5 inventory id "P-6\.3" does not start with P-5\./);
  // one pin short of its PIN_COUNTS entry (the last pin dropped)
  refused(withInventory("inventory-one-short.json"), /^refused: AC-5 inventory (holds 17 pins, PIN_COUNTS says 18|is not P-5\.1 to P-5\.18)/);
  // control: the full inventory is accepted
  const ok = runner(withInventory("inventory-full.json"));
  assert.equal(ok.status, 0, ok.all);
  pinRan(t, "C-12");
});
