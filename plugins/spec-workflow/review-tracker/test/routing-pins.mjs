#!/usr/bin/env node
// The pin runner of the model-routing build (plan step 1, IC-6 and IC-7).
//
//   node test/routing-pins.mjs AC-n [--file <path>]   run test/routing-acNN.test.mjs (or <path>) and credit each pin of AC-n
//   node test/routing-pins.mjs --repros <file>...     check reproduction files (IC-7)
//   node test/routing-pins.mjs --self                 check test/routing-pin-runner.test.mjs against the case list C-1..C-12
//
// It is a convenience check of this build's own pin tests, written to the PD-8 convention (top-level
// `test("P-n.k ...", (t) => { ...; pinRan(t, "P-n.k") })`). It is not a defence against a test file that breaks the
// convention (IC-6). It never reads the plan file: the inventory below is a constant copied from the plan's `## Pins`.
// Output goes to stdout: one line per pin, `<id> credited` or `<id> FAILED rule <n>: <why>`; a refusal prints `refused: ...`.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORTER = join(HERE, "routing-pins-reporter.mjs");

// AC number -> pin ids, copied from the plan's `## Pins`.
const INVENTORY = {
  1: ["P-1.1", "P-1.2", "P-1.3", "P-1.4"],
  2: ["P-2.1", "P-2.2", "P-2.3", "P-2.4"],
  3: ["P-3.1", "P-3.2", "P-3.3", "P-3.4", "P-3.5", "P-3.6"],
  4: ["P-4.1", "P-4.2", "P-4.3"],
  5: ["P-5.1", "P-5.2", "P-5.3", "P-5.4", "P-5.5", "P-5.6", "P-5.7", "P-5.8", "P-5.9", "P-5.10", "P-5.11", "P-5.12", "P-5.13", "P-5.14", "P-5.15", "P-5.16", "P-5.17", "P-5.18"],
  6: ["P-6.1", "P-6.2", "P-6.3", "P-6.4", "P-6.5", "P-6.6", "P-6.7", "P-6.8", "P-6.9"],
  7: ["P-7.1", "P-7.2", "P-7.3", "P-7.4", "P-7.5", "P-7.6", "P-7.7", "P-7.8", "P-7.9", "P-7.10", "P-7.11"],
  8: ["P-8.1", "P-8.2", "P-8.3", "P-8.4", "P-8.5", "P-8.6", "P-8.7", "P-8.8", "P-8.9", "P-8.10"],
  9: ["P-9.1", "P-9.2", "P-9.3"],
  10: ["P-10.1", "P-10.2", "P-10.3", "P-10.4", "P-10.5", "P-10.6", "P-10.7", "P-10.8"],
  11: ["P-11.1", "P-11.2", "P-11.3", "P-11.4", "P-11.5", "P-11.6"],
  12: ["P-12.1", "P-12.2", "P-12.3", "P-12.4", "P-12.5"],
  13: ["P-13.1", "P-13.2", "P-13.3", "P-13.4", "P-13.5", "P-13.6", "P-13.7", "P-13.8"],
  14: ["P-14.1", "P-14.2", "P-14.3"],
  15: ["P-15.1", "P-15.2", "P-15.3", "P-15.4", "P-15.5", "P-15.6", "P-15.7", "P-15.8", "P-15.9", "P-15.10", "P-15.11"],
  16: ["P-16.1", "P-16.2", "P-16.3", "P-16.4", "P-16.5", "P-16.6", "P-16.7", "P-16.8"],
  17: ["P-17.1", "P-17.2", "P-17.3", "P-17.4", "P-17.5"],
  18: ["P-18.1", "P-18.2", "P-18.3", "P-18.4"],
  19: ["P-19.1", "P-19.2"],
  20: ["P-20.1", "P-20.2", "P-20.3", "P-20.4"],
};

// AC number -> how many pins its inventory must hold (`P-<n>.1` to `P-<n>.<k>`). Written by hand, apart from INVENTORY, so an
// inventory with its last pin dropped is refused.
const PIN_COUNTS = {
  1: 4, 2: 4, 3: 6, 4: 3, 5: 18, 6: 9, 7: 11, 8: 10, 9: 3, 10: 8,
  11: 6, 12: 5, 13: 8, 14: 3, 15: 11, 16: 8, 17: 5, 18: 4, 19: 2, 20: 4,
};

// The runner's own suite (IC-7): each case is a top-level test of routing-pin-runner.test.mjs named with its id and a space.
const SELF_CASES = ["C-1", "C-2", "C-3", "C-4", "C-5", "C-6", "C-7", "C-8", "C-9", "C-10", "C-11", "C-12"];
const SELF_FILE = join(HERE, "routing-pin-runner.test.mjs");

// pinRan(t, id): the marker a pin test ends with (IC-7). Appends the id to ROUTING_PIN_LOG; does nothing when it is unset, so an
// ordinary `node --test` run of a pin file is unaffected.
export function pinRan(_t, id) {
  const log = process.env.ROUTING_PIN_LOG;
  if (log) appendFileSync(log, `${id}\n`);
}

// The reason an AC's inventory is refused, or null.
function inventoryError(n, inventory, counts) {
  const entry = Object.hasOwn(inventory, n) ? inventory[n] : undefined;
  if (entry === undefined || entry === null) return `AC-${n} has no inventory entry`;
  if (!Array.isArray(entry) || entry.length === 0) return `AC-${n} has an empty inventory entry`;
  for (const id of entry) {
    if (typeof id !== "string" || !id.startsWith(`P-${n}.`)) return `AC-${n} inventory id ${JSON.stringify(id)} does not start with P-${n}.`;
  }
  const k = Object.hasOwn(counts, n) ? counts[n] : undefined;
  if (!Number.isInteger(k) || k < 1) return `AC-${n} has no PIN_COUNTS entry`;
  for (let i = 1; i <= k; i++) {
    if (entry[i - 1] !== `P-${n}.${i}`) {
      return `AC-${n} inventory is not P-${n}.1 to P-${n}.${k}: entry ${i} is ${JSON.stringify(entry[i - 1] ?? null)}, expected "P-${n}.${i}"`;
    }
  }
  if (entry.length !== k) return `AC-${n} inventory holds ${entry.length} pins, PIN_COUNTS says ${k}`;
  return null;
}

// Runs `node --test --test-reporter=<reporter> <file>` as a standalone run (NODE_TEST_CONTEXT removed, so a runner started from
// inside `node --test` still gets a normal child) and returns what the four rules read.
function runChild(file) {
  const dir = mkdtempSync(join(tmpdir(), "routing-pins-"));
  const log = join(dir, "pins.log");
  try {
    writeFileSync(log, "");
    const env = { ...process.env, ROUTING_PIN_LOG: log };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ["--test", `--test-reporter=${REPORTER}`, file], {
      env,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      timeout: 10 * 60 * 1000,
    });
    const events = [];
    for (const line of (r.stdout ?? "").split("\n")) {
      if (!line.startsWith("{")) continue;
      try {
        const e = JSON.parse(line);
        if (e && typeof e === "object" && typeof e.e === "string") events.push(e);
      } catch {
        // not a reporter line
      }
    }
    const logged = readFileSync(log, "utf8").split("\n").filter(Boolean);
    const summaries = events.filter((e) => e.e === "summary");
    return { status: r.status, events, logged, summary: summaries.length ? summaries[summaries.length - 1] : null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const topPasses = (run) => run.events.filter((e) => e.e === "pass" && e.nesting === 0);
const ZERO_COUNTS = ["failed", "cancelled", "skipped", "todo"];
const countsAllZero = (run) => run.summary !== null && ZERO_COUNTS.every((k) => run.summary.counts?.[k] === 0);

// IC-6. Rules 1 and 2 are about the run and fail every pin; rules 3 and 4 are about the pin.
function creditPins(run, ids) {
  // A child killed or timed out has no status and no trustworthy summary: rule 1. Otherwise the summary is read first, so a failing
  // test (which also makes the child exit non-zero) is reported as rule 2 and rule 1 names only an exit status the tests did not cause.
  let global = null;
  if (run.status === null) global = { rule: 1, why: "the child exited without a status (killed or timed out)" };
  else if (!countsAllZero(run)) {
    global = { rule: 2, why: run.summary === null ? "no test:summary event" : `summary counts ${ZERO_COUNTS.map((k) => `${k} ${run.summary.counts?.[k]}`).join(", ")} (all must be 0)` };
  } else if (run.status !== 0) global = { rule: 1, why: `the child exited ${run.status}` };
  return ids.map((id) => {
    if (global) return { id, ok: false, ...global };
    const named = topPasses(run).filter((e) => e.name.startsWith(`${id} `)).length;
    if (named !== 1) return { id, ok: false, rule: 3, why: `${named} top-level passing tests named "${id} ..." (need exactly 1)` };
    const logged = run.logged.filter((x) => x === id).length;
    if (logged !== 1) return { id, ok: false, rule: 4, why: `pinRan logged ${id} ${logged} times (need exactly 1)` };
    return { id, ok: true };
  });
}

// "Nothing is credited otherwise" (IC-6): when any pin fails a rule, no pin of the run is credited, so the pins that held are
// printed as withheld rather than credited.
function report(results) {
  const allOk = results.every((r) => r.ok);
  for (const r of results) {
    if (r.ok) console.log(allOk ? `${r.id} credited` : `${r.id} not credited: another pin of the run failed`);
    else console.log(`${r.id} FAILED rule ${r.rule}: ${r.why}`);
  }
  return allOk ? 0 : 1;
}

// Node's own TAP summary names, read from the child's last test:summary event (a missing count prints 0), summed over the runs.
// Printed at column 0 after the per-pin lines so a test-runner adapter can count the executed tests.
function printSummary(runs) {
  const sum = (k) => runs.reduce((t, r) => t + (Number.isInteger(r.summary?.counts?.[k]) ? r.summary.counts[k] : 0), 0);
  console.log(`# tests ${sum("tests")}`);
  console.log(`# pass ${sum("passed")}`);
  console.log(`# fail ${sum("failed")}`);
}

// IC-7, `--repros`: a file passes when it exists, the child exited 0, the summary has tests >= 1 and no failed, cancelled,
// skipped or todo, and the marker `R:<file name without .test.mjs>` was logged once per top-level passing test.
function checkRepro(file, runs) {
  const abs = resolve(file);
  if (!existsSync(abs)) return `${file}: file does not exist`;
  const run = runChild(abs);
  runs.push(run);
  if (run.status !== 0) return `${file}: the child exited ${run.status === null ? "without a status (killed or timed out)" : run.status}`;
  if (run.summary === null) return `${file}: no test:summary event`;
  if (!(run.summary.counts?.tests >= 1)) return `${file}: no tests ran (tests ${run.summary.counts?.tests})`;
  if (!countsAllZero(run)) return `${file}: summary counts ${ZERO_COUNTS.map((k) => `${k} ${run.summary.counts?.[k]}`).join(", ")} (all must be 0)`;
  const marker = `R:${basename(abs).replace(/\.test\.mjs$/, "")}`;
  const passes = topPasses(run).length;
  const marked = run.logged.filter((x) => x === marker).length;
  if (marked !== passes) return `${file}: marker ${marker} logged ${marked} times for ${passes} top-level passing tests`;
  return null;
}

function usage(msg) {
  if (msg) console.error(msg);
  console.error("usage: routing-pins.mjs AC-n [--file <path>] | --repros <file>... | --self");
  return 1;
}

function main(argv) {
  if (Number(process.versions.node.split(".")[0]) < 24) {
    console.error("routing-pins requires Node 24 or later");
    return 1;
  }
  if (argv[0] === "--self") {
    if (argv.length !== 1) return usage("--self takes no arguments");
    if (!existsSync(SELF_FILE)) {
      console.log(`refused: ${SELF_FILE} does not exist`);
      return 1;
    }
    const run = runChild(SELF_FILE);
    const code = report(creditPins(run, SELF_CASES));
    printSummary([run]);
    return code;
  }
  if (argv[0] === "--repros") {
    const files = argv.slice(1);
    if (files.length === 0) return usage("--repros needs at least one file");
    let bad = 0;
    const runs = [];
    for (const f of files) {
      const why = checkRepro(f, runs);
      if (why) {
        bad++;
        console.log(`FAILED ${why}`);
      } else console.log(`${f} ok`);
    }
    printSummary(runs);
    return bad === 0 ? 0 : 1;
  }
  const m = /^AC-([1-9]\d*)$/.exec(argv[0] ?? "");
  if (!m) return usage(argv.length ? `unknown argument ${JSON.stringify(argv[0])}` : "");
  const n = Number(m[1]);
  let file = null;
  let inventory = INVENTORY;
  for (let i = 1; i < argv.length; i += 2) {
    if ((argv[i] === "--file" || argv[i] === "--inventory") && i + 1 < argv.length) {
      if (argv[i] === "--file") file = resolve(argv[i + 1]);
      // The runner's own suite swaps the inventory to prove the refusals (C-12); PIN_COUNTS stays the hand-written constant.
      else {
        try {
          inventory = JSON.parse(readFileSync(argv[i + 1], "utf8"));
        } catch (e) {
          return usage(`--inventory: ${e.message}`);
        }
        if (inventory === null || typeof inventory !== "object" || Array.isArray(inventory)) return usage("--inventory must be a JSON object");
      }
    } else return usage(`unknown argument ${JSON.stringify(argv[i])}`);
  }
  const why = inventoryError(n, inventory, PIN_COUNTS);
  if (why) {
    console.log(`refused: ${why}`);
    return 1;
  }
  file ??= join(HERE, `routing-ac${String(n).padStart(2, "0")}.test.mjs`);
  if (!existsSync(file)) {
    console.log(`refused: test file ${file} does not exist`);
    return 1;
  }
  const run = runChild(file);
  const code = report(creditPins(run, inventory[n]));
  printSummary([run]);
  return code;
}

let isMain = false;
try {
  isMain = Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
} catch {
  isMain = false;
}
if (isMain) process.exitCode = main(process.argv.slice(2));
