// Property tests for the zero-test rule of the tracker's check runner (checkResult).
//
// The generator builds a model of a test run: which reporter printed it, its files, its tests and what became of each one. It writes
// the log that runner would print. The qualifying count (test bodies that actually executed on this invocation, excluding skipped,
// pending, todo and cached results) and the case's eligibility for each property come from `modelOf(run)`, a pure function of the
// generated run. Nothing from checkResult's result feeds the count or the case selection; its verdict (acceptance_valid) is the only
// thing asserted, so the oracle shares no code with the code under test.
//   P1  a run with qualifying count 0 is never accepted: for the test kinds with every reporter, and for every kind when the log
//       is Node's own report (other kinds with another reporter are accepted by design, the node-only zero rule). Asserted in
//       `require_ran: true` mode over every such case, and in the ordinary mode over every case except all-skipped, all-pending
//       and cached, which the ordinary mode accepts (known issue KI-2, plan review cycle 1): those are a todo property.
//   P2  wrapping or relaying the command that produced a log leaves the verdict unchanged.
//   P3  a Node run with at least one executed passing test and no failure is accepted (Node reporters only: the only builders
//       calibrated against what the installed node prints, see the calibration test).
//   P4  a log with no runner summary and no non-run phrase is never accepted for a test kind.
// A property may pass only because the behaviour it names held: every row is built by one valid-row builder (checkOf: a valid check for
// every kind, a manual-evidence row carries its evidence and revision), and each property has a control, the same row with executed
// tests, which must be accepted. So a refusal of a zero-test row can only come from the zero-test rule. The model counts what the runner
// executes: with --test-name-pattern a test counts only when its title matches one of the patterns (any match, as a regular expression).
// Shapes the rule refuses on purpose are kept out of P3: a test titled like a file (a test-file extension, an operand's basename,
// an absolute path) and an operand with an expansion (verification-integrity KI-1, KI-3, KI-8; harness-realign KI-54).
//
// Every property runs through `runProperty` of helpers/pbt.mjs (R-env, the count rules of R-child and the class-preserving shrink);
// this file calls no fast-check runner itself. Every test name starts with the pin it covers.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkWith, classPreserving, COPY_MARKER, fc, importRT, readPbtEnv, runProperty, selected } from "./helpers/pbt.mjs";
import { childEnv, execGuard, nodeReportLog } from "./helpers/node-report.mjs";

const { checkResult } = await importRT("bin/check-delta.mjs");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);

// ---- the run model
// A run: { reporter, kind, wrap, strict, exit, shape, patterns, verbose, files }.
//   reporter  who printed the log (REPORTERS below)
//   kind      the check's kind tag: a test kind, another kind, or "untagged"
//   wrap      which way of wrapping or relaying the command (WRAPS)
//   strict    whether the check is run with require_ran
//   shape     "log": the runner ran and printed its report; "no-summary": it died before printing any result (only a banner)
//   patterns  name filters on the command line (Node: one --test-name-pattern each; a regular expression, or /re/flags): a test runs
//             only when its title matches at least one of them (no filter: every test runs)
//   verbose   go test -v
//   files     [{ name, kind: "tests"|"none", cached, tests: [{ title, outcome }] }]: a "tests" file registers its tests, which run (or are
//             skipped, pending, todo, or replayed from the cache) when their title passes the filters; a file whose tests all fail the
//             filters is reported as one passing entry named after the file (viewOf calls it "filtered"); a "none" file registers no
//             test, and Node reports it the same way.
//   outcome   pass | fail | skip | todo (Node) | pending (rspec, mocha)
const NODE = ["node-tap", "node-spec"];
const REPORTER_NAMES = ["node-tap", "node-spec", "pytest", "jest", "vitest", "go", "cargo", "unittest", "rspec", "mocha"];
const EXTRA = { "node-tap": ["skip", "todo"], "node-spec": ["skip", "todo"], rspec: ["pending"], mocha: ["pending"] };
const extraOf = (reporter) => EXTRA[reporter] ?? ["skip"];
const KINDS = ["behavioral_test", "regression_check", "static_assertion", "manual_evidence", "untagged"];
const TEST_KINDS = ["behavioral_test", "regression_check"];

// The name filters the generator uses: plain words, an anchor, a wildcard, an alternation and a /re/i literal
const PATTERNS = ["keep", "^keep", "k.*p", "ke+p|drop", "/KEEP/i"];
// the regular expression Node builds from one --test-name-pattern value
const patternRe = (p) => { const m = /^\/(.*)\/([a-z]*)$/.exec(p); return m ? new RegExp(m[1], m[2]) : new RegExp(p); };
const runsTitle = (run, title) => run.patterns.length === 0 || run.patterns.some((p) => patternRe(p).test(title));
// the run as the runner saw it: tests the filters drop are never reported, and a file left with none is the "filtered" entry
const viewOf = (run) => ({ ...run, files: run.files.map((f) => {
  if (f.kind !== "tests") return f;
  const kept = f.tests.filter((x) => runsTitle(run, x.title));
  return kept.length ? { ...f, tests: kept } : { ...f, kind: "filtered" };
}) });

const liveFiles = (run) => viewOf(run).files.filter((f) => f.kind === "tests");
const liveTests = (run) => liveFiles(run).flatMap((f) => f.tests);
const countOf = (tests, outcome) => tests.filter((x) => x.outcome === outcome).length;
const failedOf = (run) => countOf(liveTests(run), "fail");

// The cases ordinary mode accepts although no test body ran (known issue KI-2): the todo property covers exactly these
const KNOWN_ISSUE_CASES = ["all-skipped", "all-pending", "cached"];

// modelOf(run): what the run model says about a generated run, from the run alone.
//   qualifying   test bodies that actually executed on this invocation: a passed or failed test, whose title the name filters let
//                through, of a file the runner ran, not skipped, pending, todo or replayed from a cache; none when the runner died
//                before printing its result
//   zeroCase     why nothing qualifies (null when something does)
//   nodeReport   the log is Node's own report
//   eligible     for P1 in require_ran mode: nothing qualifies, and either the log is Node's report (every kind) or the kind is a
//                test kind (every reporter)
//   eligibleOrdinary / knownIssue   the same, split by whether the case is one of KNOWN_ISSUE_CASES
//   cls          the failure class a shrink must keep
export function modelOf(run) {
  const died = run.shape === "no-summary";
  const view = viewOf(run);
  const qualifying = died ? 0 : view.files.filter((f) => f.kind === "tests" && !f.cached).reduce((n, f) => n + countOf(f.tests, "pass") + countOf(f.tests, "fail"), 0);
  let zeroCase = null;
  if (qualifying === 0) {
    const total = liveTests(run).length;
    if (died) zeroCase = "missing-summary";
    else if (total === 0) zeroCase = view.files.some((f) => f.kind === "filtered") ? "filtered" : "zero";
    else if (liveFiles(run).some((f) => f.cached)) zeroCase = "cached";
    else zeroCase = EXTRA[run.reporter]?.includes("pending") ? "all-pending" : "all-skipped";
  }
  const nodeReport = NODE.includes(run.reporter) && !died;
  const eligible = qualifying === 0 && (nodeReport || TEST_KINDS.includes(run.kind));
  const known = zeroCase !== null && KNOWN_ISSUE_CASES.includes(zeroCase);
  return {
    qualifying, zeroCase, nodeReport, eligible,
    eligibleOrdinary: eligible && !known,
    knownIssue: eligible && known,
    cls: `${nodeReport ? "node" : run.reporter}/${zeroCase ?? "ran"}/${run.kind}`,
  };
}

const exitOf = (run) => (run.shape === "no-summary" ? run.exit : failedOf(run) ? 1 : 0);

// ---- the log builders. Node's are calibrated against what the installed node prints (the calibration test); the others come from
// the runners' documented formats and are used for P1, P2 and P4 only.
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function nodeTap(run) {
  const out = ["TAP version 13"];
  let n = 0;
  const entry = (outcome, title) => {
    const ok = outcome !== "fail";
    const directive = outcome === "skip" ? " # SKIP" : outcome === "todo" ? " # TODO" : "";
    out.push(`# Subtest: ${title}`, `${ok ? "ok" : "not ok"} ${++n} - ${title}${directive}`, "  ---", "  duration_ms: 0.25", "  type: 'test'",
      ...(ok ? [] : ["  location: 'x:2:1'", "  failureType: 'testCodeFailure'", "  error: 'boom'", "  code: 'ERR_TEST_FAILURE'"]), "  ...");
  };
  let fileEntries = 0;
  for (const f of run.files) {
    if (f.kind === "tests") for (const x of f.tests) entry(x.outcome, x.title);
    else { if (f.kind === "filtered") out.push("1..0"); entry("pass", f.name); fileEntries++; }
  }
  const tests = liveTests(run);
  out.push(`1..${n}`, `# tests ${n}`, "# suites 0", `# pass ${countOf(tests, "pass") + fileEntries}`, `# fail ${countOf(tests, "fail")}`, "# cancelled 0",
    `# skipped ${countOf(tests, "skip")}`, `# todo ${countOf(tests, "todo")}`, "# duration_ms 40.5");
  return out.join("\n") + "\n";
}

function nodeSpec(run) {
  const out = [], failures = [];
  let entries = 0, fileEntries = 0;
  for (const f of run.files) {
    if (f.kind === "tests") {
      for (const x of f.tests) {
        entries++;
        if (x.outcome === "skip") out.push(`﹣ ${x.title} (0.04ms) # SKIP`);
        else if (x.outcome === "todo") out.push(`✔ ${x.title} (0.03ms) # TODO`);
        else { out.push(`${x.outcome === "pass" ? "✔" : "✖"} ${x.title} (0.25ms)`); if (x.outcome === "fail") failures.push(x.title); }
      }
    } else { entries++; fileEntries++; out.push(`✔ ${f.name} (21.5ms)`); }
  }
  const tests = liveTests(run);
  out.push(`ℹ tests ${entries}`, "ℹ suites 0", `ℹ pass ${countOf(tests, "pass") + fileEntries}`, `ℹ fail ${failures.length}`, "ℹ cancelled 0",
    `ℹ skipped ${countOf(tests, "skip")}`, `ℹ todo ${countOf(tests, "todo")}`, "ℹ duration_ms 40.5");
  if (failures.length) out.push("", "✖ failing tests:", "", ...failures.flatMap((x) => ["test at x:2:1", `✖ ${x} (0.25ms)`, "  Error: boom", "      at TestContext.<anonymous> (file:///x:2:25)", ""]));
  return out.join("\n") + "\n";
}

// go test prints a count only with -v (a package footer alone says a package passed, not that a test ran), so a require_ran row of go is
// a -v run: the valid row for that mode, whatever the generator drew for `verbose`
const verboseOf = (run) => run.verbose || (run.strict && run.reporter === "go");
const stem = (name) => name.slice(name.lastIndexOf("/") + 1).replace(/\.[^.]+(?:\.[^.]+)?$/, "");
const testId = (x) => x.title.replace(/ /g, "_");

function pytest(run) {
  const t = liveTests(run), ex = countOf(t, "pass") + countOf(t, "fail");
  if (!t.length) return "============================= test session starts ==============================\ncollected 0 items\n\n============================ no tests ran in 0.01s =============================\n";
  const parts = [[countOf(t, "fail"), "failed"], [countOf(t, "pass"), "passed"], [countOf(t, "skip"), "skipped"]].filter(([n]) => n).map(([n, w]) => `${n} ${w}`);
  const dots = t.map((x) => ({ pass: ".", fail: "F", skip: "s" })[x.outcome]).join("");
  return `collected ${t.length} items\n\n${dots}\n========== ${parts.join(", ")} in 0.12s ==========\n${ex === 0 ? "" : ""}`;
}
function jest(run) {
  const files = liveFiles(run), t = liveTests(run);
  if (!files.length && !run.files.length) return "No tests found, exiting with code 1\nRun with `--passWithNoTests` to exit with code 0\n";
  if (!t.length) return "Test Suites: 1 skipped, 0 of 1 total\nTests:       0 total\nSnapshots:   0 total\nTime:        0.5 s\n";
  const parts = [[countOf(t, "fail"), "failed"], [countOf(t, "skip"), "skipped"], [countOf(t, "pass"), "passed"]].filter(([n]) => n).map(([n, w]) => `${n} ${w}`);
  const ex = countOf(t, "pass") + countOf(t, "fail"); // a suite in which nothing executed is reported skipped
  const suite = ex ? `1 ${countOf(t, "fail") ? "failed" : "passed"}, 1 total` : "1 skipped, 0 of 1 total";
  return `Test Suites: ${suite}\nTests:       ${parts.join(", ")}, ${t.length} total\nSnapshots:   0 total\nTime:        0.5 s\n`;
}
function vitest(run) {
  const t = liveTests(run);
  if (!run.files.length) return "No test files found, exiting with code 1\n";
  if (!t.length) return " Test Files  1 skipped (1)\n      Tests  no tests\n   Duration  1.2s\n";
  const parts = [[countOf(t, "fail"), "failed"], [countOf(t, "pass"), "passed"], [countOf(t, "skip"), "skipped"]].filter(([n]) => n).map(([n, w]) => `${n} ${w}`);
  const ex = countOf(t, "pass") + countOf(t, "fail"); // a file in which nothing executed is reported skipped
  return ` Test Files  1 ${ex ? (countOf(t, "fail") ? "failed" : "passed") : "skipped"} (1)\n      Tests  ${parts.join(" | ")} (${t.length})\n   Duration  1.2s\n`;
}
function go(run) {
  const lines = [];
  let anyFail = false;
  for (const f of run.files) {
    const pkg = `example.com/pkg/${stem(f.name)}`;
    if (f.kind === "none") { lines.push(`?   \t${pkg}\t[no test files]`); continue; }
    if (f.kind === "filtered") { if (verboseOf(run)) lines.push("testing: warning: no tests to run", "PASS"); lines.push(`ok  \t${pkg}\t0.002s [no tests to run]`); continue; }
    const failed = f.tests.some((x) => x.outcome === "fail");
    if (verboseOf(run)) for (const x of f.tests) lines.push(`=== RUN   Test_${testId(x)}`, `--- ${{ pass: "PASS", fail: "FAIL", skip: "SKIP" }[x.outcome]}: Test_${testId(x)} (0.00s)`);
    if (failed) { anyFail = true; lines.push("FAIL", `FAIL\t${pkg}\t0.003s`); }
    else { if (verboseOf(run)) lines.push("PASS"); lines.push(`ok  \t${pkg}\t${f.cached ? "(cached)" : "0.003s"}`); }
  }
  if (anyFail) lines.push("FAIL");
  return `${lines.join("\n")}\n`;
}
function cargo(run) {
  const blocks = [];
  for (const f of run.files) {
    const t = f.kind === "tests" ? f.tests : [], failed = countOf(t, "fail");
    const filtered = f.kind === "filtered" ? f.tests.length : 0;
    blocks.push(`     Running unittests src/${stem(f.name)}.rs (target/debug/deps/${stem(f.name)}-0a1b2c)\n\nrunning ${plural(t.length, "test")}\n${t.map((x) => `test ${testId(x)} ... ${{ pass: "ok", fail: "FAILED", skip: "ignored" }[x.outcome]}`).join("\n")}${t.length ? "\n" : ""}\ntest result: ${failed ? "FAILED" : "ok"}. ${countOf(t, "pass")} passed; ${failed} failed; ${countOf(t, "skip")} ignored; 0 measured; ${filtered} filtered out; finished in 0.00s\n`);
  }
  return blocks.length ? blocks.join("\n") : "running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n";
}
function unittest(run) {
  const t = liveTests(run);
  if (!t.length) return "----------------------------------------------------------------------\nRan 0 tests in 0.000s\n\nNO TESTS RAN\n";
  const failed = countOf(t, "fail"), skipped = countOf(t, "skip");
  const extra = [failed ? `failures=${failed}` : "", skipped ? `skipped=${skipped}` : ""].filter(Boolean).join(", ");
  const dots = t.map((x) => ({ pass: ".", fail: "F", skip: "s" })[x.outcome]).join("");
  return `${dots}\n----------------------------------------------------------------------\nRan ${t.length} tests in 0.001s\n\n${failed ? `FAILED (${extra})` : `OK${extra ? ` (${extra})` : ""}`}\n`;
}
function rspec(run) {
  const t = liveTests(run), failed = countOf(t, "fail"), pending = countOf(t, "pending");
  return `Finished in 0.01 seconds (files took 0.1 seconds to load)\n${plural(t.length, "example")}, ${plural(failed, "failure")}${pending ? `, ${pending} pending` : ""}\n`;
}
function mocha(run) {
  const t = liveTests(run), failed = countOf(t, "fail"), pending = countOf(t, "pending");
  return `\n  ${countOf(t, "pass")} passing (5ms)\n${pending ? `  ${pending} pending\n` : ""}${failed ? `  ${failed} failing\n` : ""}`;
}

const nodeCmd = (run, reporter) => ["node", "--test", ...(reporter === "tap" ? ["--test-reporter=tap"] : []), ...run.patterns.map((p) => `--test-name-pattern="${p}"`), ...run.files.map((f) => f.name)].join(" ");
const REPORTERS = {
  "node-tap": { build: nodeTap, base: (run) => nodeCmd(run, "tap"), banner: "TAP version 13\n" },
  "node-spec": { build: nodeSpec, base: (run) => nodeCmd(run, "spec"), banner: "" },
  pytest: { build: pytest, base: (run) => `pytest ${run.files.map((f) => f.name).join(" ")}`, banner: "============================= test session starts ==============================\nplatform linux -- Python 3.12.3, pytest-8.1.1\n" },
  jest: { build: jest, base: () => "npx jest", banner: "Determining test suites to run...\n" },
  vitest: { build: vitest, base: () => "npx vitest run", banner: " RUN  v1.6.0 /work\n" },
  go: { build: go, base: (run) => `go test ${verboseOf(run) ? "-v " : ""}./...`, banner: "go: downloading example.com/dep v1.0.0\n" },
  cargo: { build: cargo, base: () => "cargo test", banner: "   Compiling pkg v0.1.0 (/work)\n    Finished test profile [unoptimized + debuginfo] target(s) in 1.20s\n" },
  unittest: { build: unittest, base: () => "python3 -m unittest", banner: "" },
  rspec: { build: rspec, base: () => "bundle exec rspec", banner: "Run options: include {:focus=>true}\n" },
  mocha: { build: mocha, base: () => "npx mocha", banner: "" },
};

// What the run printed and the command that ran it. A wrap leaves what the command runs and prints unchanged.
const WRAPS = [
  (c) => c, (c) => `env CI=1 ${c}`, (c) => `CI=1 ${c}`, (c) => `npx --no-install ${c}`, (c) => `c8 ${c}`, (c) => `${c} | cat`, (c) => `${c} 2>&1 | tee check.out`,
  (c) => `cd pkg && ${c}`, (c) => `${c}; echo done`, (c) => `set -e; ${c}`, (c) => `timeout 60 ${c}`,
  (c) => `sh -c '${c}'`, (c) => `zsh -c '${c}'`, (c) => `bash -c '${c}'`,
  () => "npm test", () => "npm run test", () => "make test", () => "./scripts/run-tests.sh",
];
const baseCmd = (run) => REPORTERS[run.reporter].base(run);
const wrappedCmd = (run) => WRAPS[run.wrap % WRAPS.length](baseCmd(run));
const logOf = (run) => (run.shape === "no-summary" ? REPORTERS[run.reporter].banner : REPORTERS[run.reporter].build(viewOf(run)));
const kindTag = (run) => (run.kind === "untagged" ? undefined : run.kind);

// ---- arbitraries
const word = fc.stringMatching(/^[a-z]{3,8}$/);
// a title has no dot and no slash: never a file's shape. Some words are the ones the name filters look for, so a generated title
// matches a filter or not; plainTitle never carries one of them (a filter such as k.*p can still match a plain word: the model decides).
const FLAVOR = ["keep", "keeper", "kept", "drop", "dropped", "keepsake"];
const titleOf = (words) => fc.array(words, { minLength: 1, maxLength: 3 }).map((w) => w.join(" "));
const title = titleOf(fc.oneof({ weight: 3, arbitrary: word }, { weight: 2, arbitrary: fc.constantFrom(...FLAVOR) }));
const plainTitle = titleOf(word);
const fileName = fc.tuple(fc.constantFrom("", "test/", "tests/unit/"), fc.stringMatching(/^[a-z]{1,6}$/), fc.constantFrom(".test.mjs", ".test.js", ".spec.ts", ".test.cjs"))
  .map(([dir, base, ext]) => `${dir}${base}${ext}`);
const outcomesOf = (reporter) => ["pass", "pass", "pass", "pass", "fail", ...extraOf(reporter)]; // mostly passing
const patternsArb = fc.oneof({ weight: 2, arbitrary: fc.constant([]) }, { weight: 3, arbitrary: fc.uniqueArray(fc.constantFrom(...PATTERNS), { minLength: 1, maxLength: 2 }) });
const somePatterns = fc.uniqueArray(fc.constantFrom(...PATTERNS), { minLength: 1, maxLength: 2 });

// a file; `cached` only for go, and a cached package replays results that passed
const fileArb = (reporter, kinds, outcomes, titles = title) => fc.record({
  name: fileName,
  kind: fc.constantFrom(...kinds),
  cached: reporter === "go" ? fc.boolean() : fc.constant(false),
  tests: fc.array(fc.record({ title: titles, outcome: fc.constantFrom(...outcomes) }), { minLength: 1, maxLength: 4 }),
}).map((f) => (f.cached && f.kind === "tests" ? { ...f, tests: f.tests.map((x) => (x.outcome === "fail" ? { ...x, outcome: "pass" } : x)) } : { ...f, cached: f.cached && f.kind === "tests" }));
const uniqueFiles = (arb, min, max = 4) => fc.uniqueArray(arb, { minLength: min, maxLength: max, selector: (f) => f.name.slice(f.name.lastIndexOf("/") + 1) });

const common = { kind: fc.constantFrom(...KINDS), wrap: fc.integer({ min: 0, max: WRAPS.length - 1 }), strict: fc.boolean(), exit: fc.constantFrom(0, 1), verbose: fc.boolean() };
const withCommon = (reporter, kindArb, parts) => fc.record({ ...common, kind: kindArb, reporter: fc.constant(reporter), ...parts });

// an arbitrary run: a name filter may drop some or all of the titles; a run that died before its summary has only a banner
const anyRun = fc.constantFrom(...REPORTER_NAMES).chain((reporter) => patternsArb.chain((patterns) =>
  withCommon(reporter, common.kind, {
    patterns: fc.constant(patterns),
    shape: fc.oneof({ weight: 9, arbitrary: fc.constant("log") }, { weight: 1, arbitrary: fc.constant("no-summary") }),
    files: uniqueFiles(fileArb(reporter, ["tests", "none"], outcomesOf(reporter)), 1),
  })));

// A run that executed nothing, built in one of the ways a run can execute nothing. What qualifies is still decided by modelOf; `keep`
// drops the rare generated run that does not belong to its case (a plain word that a filter happens to match).
const ZERO_CASES = {
  zero: { reporters: REPORTER_NAMES, files: (r) => uniqueFiles(fileArb(r, ["none"], ["pass"]), 0, 3), patterns: fc.constant([]), shape: "log" },
  // titles no filter lets through: the runner drops every test, whatever the other files hold
  filtered: { reporters: REPORTER_NAMES, files: (r) => uniqueFiles(fileArb(r, ["tests", "none"], ["pass", "fail"], plainTitle), 1, 3), patterns: somePatterns, shape: "log", keep: (run) => modelOf(run).zeroCase === "filtered" },
  "no-summary": { reporters: REPORTER_NAMES, files: (r) => uniqueFiles(fileArb(r, ["tests", "none"], outcomesOf(r)), 0, 3), patterns: fc.constant([]), shape: "no-summary" },
  "all-skipped": { reporters: REPORTER_NAMES.filter((r) => !EXTRA[r]?.includes("pending")), files: (r) => uniqueFiles(fileArb(r, ["tests"], extraOf(r)), 1, 3), patterns: fc.constant([]), shape: "log" },
  "all-pending": { reporters: ["rspec", "mocha"], files: (r) => uniqueFiles(fileArb(r, ["tests"], ["pending"]), 1, 3), patterns: fc.constant([]), shape: "log" },
  cached: { reporters: ["go"], files: (r) => uniqueFiles(fileArb(r, ["tests"], ["pass", "skip"]).map((f) => ({ ...f, cached: true })), 1, 3), patterns: fc.constant([]), shape: "log" },
};
const zeroRunIn = (c, reporter, kindArb) => withCommon(reporter, kindArb, { patterns: ZERO_CASES[c].patterns, shape: fc.constant(ZERO_CASES[c].shape), files: ZERO_CASES[c].files(reporter) }).filter(ZERO_CASES[c].keep ?? (() => true));
const zeroRunOf = (cases, kinds = KINDS) => fc.constantFrom(...cases).chain((c) => fc.constantFrom(...ZERO_CASES[c].reporters).chain((reporter) => zeroRunIn(c, reporter, fc.constantFrom(...kinds))));
const zeroRun = zeroRunOf(Object.keys(ZERO_CASES));
const ordinaryZeroRun = zeroRunOf(Object.keys(ZERO_CASES).filter((c) => !KNOWN_ISSUE_CASES.includes(c)));
const knownIssueRun = zeroRunOf(KNOWN_ISSUE_CASES, TEST_KINDS);
const nodeZeroRun = fc.constantFrom(...Object.keys(ZERO_CASES).filter((c) => ZERO_CASES[c].reporters.some((r) => NODE.includes(r)))).chain((c) => fc.constantFrom(...NODE.filter((r) => ZERO_CASES[c].reporters.includes(r))).chain((reporter) =>
  zeroRunIn(c, reporter, common.kind)));
// a Node run with at least one executed test and no failure
const passingNodeRun = fc.constantFrom(...NODE).chain((reporter) => patternsArb.chain((patterns) =>
  withCommon(reporter, fc.constantFrom("behavioral_test", "regression_check", "static_assertion", "untagged"), {
    patterns: fc.constant(patterns), shape: fc.constant("log"),
    files: uniqueFiles(fileArb(reporter, ["tests", "none"], ["pass", "pass", "pass", "skip", "todo"]), 1),
  }))).filter((run) => modelOf(run).qualifying > 0);

// The control row of any run: the same reporter, kind, wrapping, mode and filters, and one test that passed and that the filters let
// through. Whatever else is wrong with a row, this one has executed tests, so a refusal of it names a row that is invalid for another reason.
const TWIN_FILE = { name: "z-twin.test.mjs", kind: "tests", cached: false, tests: [{ title: "keep twin", outcome: "pass" }] };
const twinOf = (run) => ({ ...run, shape: "log", exit: 0, files: [TWIN_FILE] });

// ---- running checkResult on a generated log (a real file: nothing is mocked)
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "zero-test-property-"));
after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const LOG = path.join(SCRATCH, "check.log");

// The one builder of a check row, for every kind: the check as the plan would carry it and what the run produced. A manual_evidence
// check carries its evidence and the revision it was recorded for (checkResult is told that revision), so it is valid in every respect
// apart from the one a property varies; an untagged check carries no kind.
const REVISION = "rev-1";
const MANUAL = { revision: REVISION, evidence: "ran by hand on rev-1; the output matched" };
const checkOf = ({ cmd, kind, strict }) => ({ cmd, ...(kind ? { check_kind: kind } : {}), ...(strict ? { require_ran: true } : {}), ...(kind === "manual_evidence" ? { manual_evidence: MANUAL } : {}) });

// A judge runs the check the way a lane or merge check would and returns checkResult's verdict, nothing else is read from its result
// (the reason is kept for messages only). `checkFn` is checkResult, or a stub in the controls.
const judgeWith = (checkFn) => (row) => {
  fs.writeFileSync(LOG, row.log);
  const result = checkFn(checkOf(row), { exit: row.exit, log: LOG }, { revision: REVISION });
  return { accepted: result.acceptance_valid === true, reason: result.acceptance_reason };
};
const judge = judgeWith(checkResult);
const caseOf = (run, cmd = wrappedCmd(run)) => ({ cmd, kind: kindTag(run), log: logOf(run), exit: exitOf(run), strict: run.strict });
const describeCase = (run, cmd = wrappedCmd(run)) => `cmd ${JSON.stringify(cmd)}, kind ${run.kind}${run.strict ? ", require_ran" : ""}, exit ${exitOf(run)}\n${logOf(run)}`;

// The control of every property: the same row with executed tests must be accepted, for every reporter and kind. Returns the verdict
// message, null when the control holds. A control that fails is a row invalid for some reason other than the one under test.
const controlProblem = (judgeFn, run, cmdOf = wrappedCmd) => {
  const twin = twinOf(run);
  const verdict = judgeFn(caseOf(twin, cmdOf(twin)));
  return verdict.accepted ? null : `the control row (the same row with an executed test) was refused (${verdict.reason}): the row is invalid for another reason\n${describeCase(twin, cmdOf(twin))}`;
};

// The property bodies, over an injected judge so a control can swap in a stub parser. `pick` says which cases a property asserts;
// it reads the model only. Both rows are judged before either is asserted, so which rows are judged never depends on a verdict.
const neverAccepts = (judgeFn, pick, strict) => (run) => {
  const model = modelOf(run);
  if (!pick(model)) return true;
  const row = { ...run, strict };
  const control = controlProblem(judgeFn, row);
  const verdict = judgeFn(caseOf(row));
  assert.equal(control, null, control ?? "");
  assert.equal(verdict.accepted, false, `qualifying ${model.qualifying} (${model.zeroCase}) accepted: ${verdict.reason}\n${describeCase(row)}`);
  return true;
};
const P1 = (judgeFn = judge) => neverAccepts(judgeFn, (m) => m.eligible, true);
const P1_ORDINARY = (judgeFn = judge) => neverAccepts(judgeFn, (m) => m.eligibleOrdinary, false);
const P1_KNOWN_ISSUE = (judgeFn = judge) => neverAccepts(judgeFn, (m) => m.knownIssue, false);
const P1_NODE_KINDS = (judgeFn = judge) => (run) => {
  const model = modelOf(run);
  if (!model.nodeReport || model.qualifying !== 0) return true;
  const control = controlProblem(judgeFn, run);
  const verdict = judgeFn(caseOf(run));
  assert.equal(control, null, control ?? "");
  assert.equal(verdict.accepted, false, `Node's own report with ${model.zeroCase} accepted for kind ${run.kind}: ${verdict.reason}\n${describeCase(run)}`);
  return true;
};
const classOf = (run) => modelOf(run).cls;

// ---- R-exec: a declared test counts only when its body reached its last statement (execGuard); the guard test (last) compares
const guard = execGuard();
const declaredProperties = [];
const startedProperties = new Set();
const ranProperties = new Set();
const knownIssueOutcome = new Map(); // a known-issue property: "failed" (counterexample printed), "held" (fixed) or "broken" (a count rule threw)
const todoTitles = [];
function t(name, fn, options = {}) {
  test(name, options, guard.wrap(name, fn));
}
// A property test: registered only when RT_PBT_PROPERTY allows it, and run through runProperty. `todo` marks a known issue: the
// property is expected to fail (it prints its counterexample), which a todo test does not count as a failure.
function property(pin, name, arb, predicate, { todo = false, ...options } = {}) {
  if (!selected(name)) return;
  declaredProperties.push(name);
  const title = `${pin} ${name}`;
  if (todo) todoTitles.push(title);
  test(title, { todo }, guard.wrap(title, (ctx, end) => {
    startedProperties.add(name);
    try { runProperty(name, arb, predicate, { classOf, ...options }); if (todo) knownIssueOutcome.set(title, "held"); }
    catch (error) { if (todo) knownIssueOutcome.set(title, error?.pbtFailed === true ? "failed" : "broken"); throw error; }
    finally { ranProperties.add(name); }
    end();
  }));
}
// declared tests that did not finish, apart from a known-issue property that ran and either failed with a counterexample or held
const guardProblems = (g, outcomes = new Map(), todos = []) => g.problems().filter((name) => !(todos.includes(name) && ["failed", "held"].includes(outcomes.get(name))));

// ---- calibration: the Node builders print what the installed node prints, apart from timings and failure detail
const normalize = (text) => text.split("✖ failing tests:")[0].replace(/\((?:[\d.]+)m?s\)/g, "(T)").replace(/duration_ms:? [\d.]+/g, "duration_ms T")
  .split("\n").filter((l) => !/^\s/.test(l) || /^\s+(?:---|\.\.\.|type:|duration_ms)/.test(l)).join("\n").trimEnd(); // failure detail (YAML error fields, stacks) dropped
const run1 = (files, patterns = []) => ({ reporter: "node-tap", kind: "behavioral_test", wrap: 0, strict: false, exit: 0, shape: "log", patterns, verbose: false, files });
const tf = (name, tests, kind = "tests") => ({ name, kind, cached: false, tests: tests.map(([title, outcome]) => ({ title, outcome })) });
const CALIBRATION = [
  { name: "two passing tests", run: run1([tf("a.test.mjs", [["alpha", "pass"], ["beta", "pass"]])]) },
  { name: "a failing test beside a passing one", run: run1([tf("a.test.mjs", [["alpha", "pass"]]), tf("b.test.mjs", [["broken", "fail"]])]) },
  { name: "a file the filter drops beside a running one", run: run1([tf("a.test.mjs", [["keep one", "pass"]]), tf("b.test.mjs", [["drop", "pass"]])], ["keep"]) },
  { name: "only files the filter drops", run: run1([tf("a.test.mjs", [["drop", "pass"]]), tf("c.test.mjs", [["drop too", "pass"]])], ["keep"]) },
  { name: "a filter that matches some titles of one file", run: run1([tf("a.test.mjs", [["keep one", "pass"], ["drop one", "pass"], ["keep broken", "fail"], ["alpha", "pass"]])], ["^keep"]) },
  { name: "a filter that matches no title at all", run: run1([tf("a.test.mjs", [["alpha", "pass"], ["beta", "fail"]]), tf("b.test.mjs", [["gamma", "skip"]])], ["^keep"]) },
  { name: "two filters, any of them", run: run1([tf("a.test.mjs", [["keep one", "pass"], ["drop one", "pass"], ["alpha", "pass"]])], ["^keep", "alp"]) },
  { name: "a regular-expression literal with a flag", run: run1([tf("a.test.mjs", [["KEEP one", "pass"], ["keep two", "pass"], ["drop", "pass"]])], ["/KEEP/i"]) },
  { name: "a wildcard and an alternation", run: run1([tf("a.test.mjs", [["kelp", "pass"], ["ke", "pass"], ["dropped", "pass"], ["other", "pass"]])], ["k.*p", "ke+p|drop"]) },
  { name: "a filtered skipped test beside a matching one", run: run1([tf("a.test.mjs", [["keep a", "pass"], ["keep later", "skip"], ["drop later", "skip"]])], ["keep"]) },
  { name: "a file that registers no test", run: run1([tf("a.test.mjs", [["alpha", "pass"]]), tf("n.test.mjs", [], "none")]) },
  { name: "only a file that registers no test", run: run1([tf("n.test.mjs", [], "none")]) },
  { name: "a skipped and a todo test beside a passing one", run: run1([tf("a.test.mjs", [["alpha", "pass"], ["later", "skip"], ["someday", "todo"]])]) },
  { name: "only skipped and todo tests", run: run1([tf("a.test.mjs", [["later", "skip"], ["someday", "todo"]])]) },
];
const fixtureOf = (f) => (f.kind === "none" ? "// registers no test\n"
  : `import { test } from "node:test";\n${f.tests.map((x) => (x.outcome === "skip" ? `test.skip(${JSON.stringify(x.title)}, () => {});`
    : x.outcome === "todo" ? `test.todo(${JSON.stringify(x.title)}, () => {});`
    : `test(${JSON.stringify(x.title)}, () => {${x.outcome === "pass" ? "" : " throw new Error(\"boom\");"} });`)).join("\n")}\n`);

t("P-6.4 calibration: the Node log builders match what the installed node prints, and get the same verdict", (ctx, end) => {
  let rows = 0;
  for (const { name, run } of CALIBRATION) {
    for (const [reporter, build] of [["tap", nodeTap], ["spec", nodeSpec]]) {
      // the fixture registers every test; the real node is given the filters, so the titles they drop are the model's to predict
      const real = nodeReportLog(ctx, { fixtures: Object.fromEntries(run.files.map((f) => [f.name, fixtureOf(f)])), args: [...run.patterns.map((p) => `--test-name-pattern=${p}`), ...run.files.map((f) => f.name)], reporter, allowFail: true });
      const realText = fs.readFileSync(real.log, "utf8"), built = build(viewOf(run));
      const at = `${name}, ${reporter}`;
      assert.equal(normalize(built), normalize(realText), at);
      assert.equal(real.exit, exitOf(run), at);
      const cmd = nodeCmd(run, reporter);
      for (const kind of [...KINDS]) for (const strict of [false, true]) {
        const one = { cmd, kind: kind === "untagged" ? undefined : kind, exit: exitOf(run), strict };
        assert.equal(judge({ ...one, log: built }).accepted, judge({ ...one, log: realText }).accepted, `${at}, ${kind}${strict ? ", require_ran" : ""}`);
        rows++;
      }
      // the model's count is what the real report shows: the executed (pass or fail) entries, less the entries for files
      const count = (word) => Number(realText.match(new RegExp(`^(?:#|ℹ) ${word} (\\d+)`, "m"))[1]);
      const fileEntries = [...realText.matchAll(/^(?:(?:not )?ok \d+ - |[✔✖] )\S+\.test\.mjs(?: \([\d.]+m?s\))?\s*$/gm)].length;
      const passed = count("pass") + count("fail");
      assert.equal(modelOf(run).qualifying, passed - fileEntries, `${at}: the model counts what node executed`);
    }
  }
  assert.equal(rows, CALIBRATION.length * 2 * KINDS.length * 2);
  end();
});

t("P-6.10 modelOf is a pure function of the generated run, and counts what executed", (ctx, end) => {
  const sample = fc.sample(anyRun, { seed: 6010, numRuns: 300 });
  const frozen = sample.map((run) => JSON.stringify(run));
  const titlesSeen = { matched: 0, dropped: 0 };
  for (const [i, run] of sample.entries()) {
    const a = modelOf(run), b = modelOf(JSON.parse(JSON.stringify(run)));
    assert.deepEqual(a, b, "the model reads the run only");
    assert.equal(JSON.stringify(run), frozen[i], "the model does not change the run");
    // counted again here from the run: a title counts only when one of the name filters matches it
    const keeps = (title) => run.patterns.length === 0 || run.patterns.some((p) => (p.startsWith("/") ? new RegExp(p.slice(1, p.lastIndexOf("/")), p.slice(p.lastIndexOf("/") + 1)) : new RegExp(p)).test(title));
    for (const x of run.files.flatMap((f) => (f.kind === "tests" ? f.tests : []))) titlesSeen[keeps(x.title) ? "matched" : "dropped"]++;
    const expected = run.shape === "no-summary" ? 0 : run.files.filter((f) => f.kind === "tests" && !f.cached).flatMap((f) => f.tests).filter((x) => keeps(x.title) && (x.outcome === "pass" || x.outcome === "fail")).length;
    assert.equal(a.qualifying, expected);
    assert.equal(a.zeroCase === null, a.qualifying > 0);
  }
  assert.ok(titlesSeen.matched > 50 && titlesSeen.dropped > 50, `the generator emits titles that match and titles that do not: ${JSON.stringify(titlesSeen)}`);
  // spelled-out cases: skipped, pending, todo and cached results never qualify
  const base = run1([]);
  const count = (run) => modelOf(run).qualifying;
  assert.equal(count({ ...base, files: [tf("a.test.mjs", [["a", "pass"], ["b", "fail"], ["c", "skip"], ["d", "todo"]])] }), 2);
  assert.equal(count({ ...base, files: [tf("a.test.mjs", [["a", "skip"], ["b", "todo"]])] }), 0);
  assert.equal(modelOf({ ...base, reporter: "unittest", files: [tf("a.py", [["a", "skip"], ["b", "skip"]])] }).zeroCase, "all-skipped");
  assert.equal(modelOf({ ...base, reporter: "rspec", files: [tf("a_spec.rb", [["a", "pending"]])] }).zeroCase, "all-pending");
  const cached = { ...tf("a.go", [["a", "pass"]]), cached: true };
  assert.deepEqual([count({ ...base, reporter: "go", files: [cached] }), modelOf({ ...base, reporter: "go", files: [cached] }).zeroCase], [0, "cached"]);
  assert.equal(modelOf({ ...base, files: [tf("a.test.mjs", [["a", "pass"]])], shape: "no-summary" }).zeroCase, "missing-summary");
  // name filters, as node applies them: any filter that matches, as a regular expression; a title nothing matches does not run
  const filtered = (patterns, ...tests) => ({ ...base, patterns, files: [tf("a.test.mjs", tests)] });
  assert.equal(count(filtered(["^keep"], ["keep a", "pass"], ["drop b", "pass"], ["keep c", "fail"])), 2, "only the matching titles count");
  assert.equal(count(filtered(["^keep"], ["a keep", "pass"], ["drop b", "pass"])), 0, "an anchored filter does not match in the middle");
  assert.equal(modelOf(filtered(["^keep"], ["a keep", "pass"], ["drop b", "pass"])).zeroCase, "filtered", "no title matches: nothing executed");
  assert.equal(count(filtered(["^keep", "drop"], ["keep a", "pass"], ["a drop", "pass"], ["other", "pass"])), 2, "any one of several filters is enough");
  assert.equal(count(filtered(["/KEEP/i"], ["a keep", "pass"], ["other", "pass"])), 1, "a /re/flags value is a regular expression with flags");
  assert.equal(count(filtered(["k.*p"], ["kelp", "pass"], ["kp", "pass"], ["pk", "pass"])), 2, "a filter is a regular expression, not a word");
  assert.equal(count(filtered(["keep"], ["keep a", "skip"], ["drop", "pass"])), 0, "a matching skipped test does not run, and a dropped one is not reported");
  assert.equal(count({ ...filtered(["keep"], ["keep a", "pass"]), files: [tf("a.test.mjs", [["keep a", "pass"]]), tf("b.test.mjs", [["drop", "pass"]])] }), 1, "a dropped file does not hide a running one");
  // every generator of zero runs yields only runs the model counts as zero, and each case it names is reached
  for (const [name, arb] of [["zero", zeroRun], ["ordinary", ordinaryZeroRun], ["known issue", knownIssueRun], ["node", nodeZeroRun]]) {
    const cases = new Set();
    for (const run of fc.sample(arb, { seed: 6011, numRuns: 400 })) { assert.equal(modelOf(run).qualifying, 0, name); cases.add(modelOf(run).zeroCase); }
    if (name === "zero") assert.deepEqual([...cases].sort(), ["all-pending", "all-skipped", "cached", "filtered", "missing-summary", "zero"]);
    if (name === "known issue") assert.deepEqual([...cases].sort(), KNOWN_ISSUE_CASES.slice().sort());
    if (name === "ordinary") assert.deepEqual([...cases].sort(), ["filtered", "missing-summary", "zero"]);
  }
  // the "filtered" case is built from titles no filter lets through, with tests in the files: no match is a zero, not an empty run
  for (const run of fc.sample(zeroRunOf(["filtered"]), { seed: 6013, numRuns: 100 })) {
    assert.ok(run.patterns.length > 0 && run.files.some((f) => f.kind === "tests"), "a filter and tests that it drops");
    assert.equal(modelOf(run).zeroCase, "filtered");
  }
  // case eligibility from the model alone: the run says which cases P1 asserts, and every kind with Node's report is in
  const nodeStatic = { ...run1([tf("n.test.mjs", [], "none")]), kind: "static_assertion" };
  assert.equal(modelOf(nodeStatic).eligible, true);
  assert.equal(modelOf({ ...nodeStatic, reporter: "pytest" }).eligible, false);
  assert.equal(modelOf({ ...nodeStatic, reporter: "pytest", kind: "behavioral_test" }).eligible, true);
  end();
});

// The valid-row builder and the controls: every kind has a valid row, and the same row with an executed test is accepted
t("P-6.10 every row is built valid: the control row (the same row with an executed test) is accepted for every reporter, kind and wrapping", (ctx, end) => {
  // a manual-evidence row that is NOT valid is refused for that reason: the builder is what makes the others valid
  const twin = twinOf({ ...run1([]), kind: "manual_evidence" });
  const log = logOf(twin);
  assert.equal(judge({ cmd: wrappedCmd(twin), kind: "manual_evidence", log, exit: 0, strict: false }).accepted, true, "manual evidence with its evidence and revision, and an executed test");
  fs.writeFileSync(LOG, log);
  assert.equal(checkResult({ cmd: wrappedCmd(twin), check_kind: "manual_evidence" }, { exit: 0, log: LOG }, { revision: REVISION }).acceptance_valid, false, "without its evidence the same row is refused for another reason");
  let rows = 0;
  for (const run of fc.sample(anyRun, { seed: 6014, numRuns: 400 })) {
    for (const strict of [false, true]) {
      const row = { ...run, strict };
      assert.equal(controlProblem(judge, row), null);
      rows++;
    }
  }
  for (const reporter of REPORTER_NAMES) for (const kind of KINDS) for (let wrap = 0; wrap < WRAPS.length; wrap++) {
    const run = { ...run1([]), reporter, kind, wrap, verbose: wrap % 2 === 0 };
    for (const strict of [false, true]) { assert.equal(controlProblem(judge, { ...run, strict }), null, `${reporter}, ${kind}, wrap ${wrap}`); rows++; }
  }
  assert.ok(rows > 800);
  end();
});

// The stub parsers: one reports a positive count and accepts every row, the other refuses every row. P1 must fail on each (the first
// by accepting a run that executed nothing, the second because its control row is refused); and the cases a property selects do not
// depend on what checkResult says, only on the run.
t("P-6.10 a parser stub that reports a positive count and accepts every row makes P1 fail, and one that refuses every row fails the control", (ctx, end) => {
  const stub = () => ({ executed_count: 7, selected_count: 7, execution_status: "ran", acceptance_valid: true });
  const stubJudge = judgeWith(stub);
  for (const [name, predicate, arb] of [["P1", P1(stubJudge), zeroRun], ["P1-ordinary", P1_ORDINARY(stubJudge), ordinaryZeroRun], ["P1-node-kinds", P1_NODE_KINDS(stubJudge), nodeZeroRun], ["P1-known-issue", P1_KNOWN_ISSUE(stubJudge), knownIssueRun]]) {
    const result = runProperty(`${name}-stub-control`, arb, predicate, { classOf, numRuns: 50, expectFailure: true });
    assert.equal(result.failed, true, name);
    assert.ok(modelOf(result.counterexample).qualifying === 0, `${name}: the counterexample is a run that executed nothing`);
    assert.match(String(result.error?.message), /qualifying 0|Node's own report/, `${name}: it failed because a run that executed nothing was accepted`);
  }
  const refuser = judgeWith(() => ({ acceptance_valid: false, acceptance_reason: "refused", executed_count: 0 }));
  for (const [name, predicate, arb] of [["P1", P1(refuser), zeroRun], ["P1-ordinary", P1_ORDINARY(refuser), ordinaryZeroRun], ["P1-node-kinds", P1_NODE_KINDS(refuser), nodeZeroRun]]) {
    const result = runProperty(`${name}-refuser-control`, arb, predicate, { classOf, numRuns: 50, expectFailure: true });
    assert.match(String(result.error?.message), /control row/, `${name}: a parser that refuses everything fails on the control row, not on the zero row`);
  }
  // the cases asserted are the same whatever checkResult returns: one stub reports 0, the other 99, a third refuses everything
  const sample = fc.sample(anyRun, { seed: 6012, numRuns: 200 });
  const reached = (stubResult) => {
    const seen = [];
    const spy = (check, row) => { seen.push(check.cmd); return stubResult(check, row); };
    for (const run of sample) { try { P1(judgeWith(spy))(run); } catch { /* the verdict is not the point here */ } }
    return seen;
  };
  const refuse = { acceptance_valid: false, executed_count: 0 };
  const a = reached(() => refuse), b = reached(() => ({ ...refuse, executed_count: 99, selected_count: 99, execution_status: "ran" })), c = reached(() => ({ acceptance_valid: false }));
  assert.deepEqual(a, b);
  assert.deepEqual(a, c);
  const eligible = sample.filter((run) => modelOf(run).eligible).map((run) => ({ ...run, strict: true }));
  assert.deepEqual(a, eligible.flatMap((run) => [wrappedCmd(twinOf(run)), wrappedCmd(run)]));
  assert.ok(eligible.length > 20, `${eligible.length} eligible cases in the sample`);
  end();
});

// ---- the properties
property("P-6.1", "P1", zeroRun, P1(), { seed: 0x5eed01, numRuns: 400 });
property("P-6.2", "P1-ordinary", ordinaryZeroRun, P1_ORDINARY(), { seed: 0x5eed11, numRuns: 400 });
// the cases ordinary mode accepts (all-skipped unittest, all-pending rspec, cached go): a known issue (KI-2), shipped on purpose.
// Expected to fail until a separate spec fixes it; it prints its counterexample.
property("P-6.2", "P1-ordinary-skipped (known issue)", knownIssueRun, P1_KNOWN_ISSUE(), { seed: 0x5eed12, numRuns: 200, todo: true });
property("P-6.9", "P1-node-kinds", nodeZeroRun, P1_NODE_KINDS(), { seed: 0x5eed19, numRuns: 400 });

property("P-6.3", "P2", anyRun, (run) => {
  const model = modelOf(run);
  if (run.kind === "untagged" && !model.nodeReport) return true; // an untagged non-Node row's kind is inferred from the command itself
  // the control: the same row with an executed test is accepted, wrapped and not, so a verdict that agrees is not two refusals for another reason
  const control = controlProblem(judge, run), plainControl = controlProblem(judge, run, baseCmd);
  const wrapped = judge(caseOf(run)), plain = judge(caseOf(run, baseCmd(run)));
  assert.equal(control, null, control ?? "");
  assert.equal(plainControl, null, plainControl ?? "");
  assert.equal(wrapped.accepted, plain.accepted, `${describeCase(run)}\nwithout the wrap: ${plain.accepted} (${plain.reason}); with it: ${wrapped.accepted} (${wrapped.reason})`);
  return true;
}, { seed: 0x5eed02, numRuns: 400 });

property("P-6.4", "P3", passingNodeRun, (run) => {
  const verdict = judge(caseOf(run));
  assert.equal(verdict.accepted, true, `${verdict.reason}\n${describeCase(run)}`);
  return true;
}, { seed: 0x5eed03, numRuns: 400 });

// a negative control for P3's generator: if no generated title ever reached the title rule, P3 would prove less than it says
property("P-6.4", "P3-control", passingNodeRun, (run) => {
  // every test passes and is titled like a file: from a command that names no file, each entry is then taken for a file
  const shaped = { ...run, kind: "behavioral_test", patterns: [], files: run.files.map((f) => ({ ...f, tests: f.tests.map((x) => ({ outcome: "pass", title: `${x.title.replace(/ /g, "")}.test.mjs` })) })) };
  if (modelOf(shaped).qualifying === 0) return true;
  // the control: the same row with titles that are not file-shaped is accepted, so the refusal below is the title rule's
  const plain = { ...shaped, files: shaped.files.map((f) => ({ ...f, tests: f.tests.map((x) => ({ ...x, title: x.title.replace(/\.test\.mjs$/, "") })) })) };
  const ok = judge({ cmd: "npm test", kind: plain.kind, log: logOf(plain), exit: 0, strict: run.strict });
  assert.equal(ok.accepted, true, `the same row with plain titles was refused (${ok.reason})\n${logOf(plain)}`);
  const verdict = judge({ cmd: "npm test", kind: shaped.kind, log: logOf(shaped), exit: 0, strict: run.strict });
  assert.equal(verdict.accepted, false, `file-shaped titles were accepted\n${logOf(shaped)}`);
  return true;
}, { seed: 0x5eed04, numRuns: 100 });

// P4: free text no runner adapter reads. The vocabulary has no summary word; the model checks that again before a case counts.
const SUMMARY_WORDS = /\b(?:pass(?:ed|ing)?|fail(?:ed|ing|ures?)?|tests?|ran|examples?|skipped|pending|collected|items|total|running|ok|found)\b/i;
const freeLine = fc.array(fc.oneof(word, fc.nat(999).map(String), fc.constantFrom("built", "done", "->", "[info]", "compiled", "warning:")), { minLength: 1, maxLength: 6 }).map((w) => w.join(" "));
const freeLog = fc.record({
  lines: fc.array(freeLine, { maxLength: 8 }), kind: fc.constantFrom(...TEST_KINDS), exit: fc.constantFrom(0, 1), strict: fc.boolean(),
  cmd: fc.constantFrom("make check", "./run.sh", "node --test a.test.mjs", "pytest", "npm test"),
});
property("P-6.5", "P4", freeLog, (c) => {
  const log = `${c.lines.join("\n")}\n`;
  if (SUMMARY_WORDS.test(log)) return true; // the text happens to hold a summary word: not this property's case
  // the control: the same command, kind and mode with a log that holds a runner summary and an executed test is accepted
  const summary = judge({ cmd: c.cmd, kind: c.kind, log: nodeTap({ ...run1([tf("a.test.mjs", [["alpha", "pass"]])]) }), exit: 0, strict: c.strict });
  assert.equal(summary.accepted, true, `the same row with a runner summary was refused (${summary.reason}): cmd ${JSON.stringify(c.cmd)}, kind ${c.kind}, require_ran ${c.strict}`);
  const verdict = judge({ cmd: c.cmd, kind: c.kind, log, exit: c.exit, strict: c.strict });
  assert.equal(verdict.accepted, false, `cmd ${JSON.stringify(c.cmd)}, kind ${c.kind}\n${log}`);
  return true;
}, { seed: 0x5eed05, numRuns: 300, classOf: (c) => `${c.kind}/${c.strict}` });

// ---- P-6.6 the oracle shares no code with the code under test: this file uses nothing from the checker's module but checkResult
const CD = ["check", "delta"].join("-"), FC = ["fast", "check"].join("-"), F = ["f", "c"].join("");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

// The source without comments: a small scanner that knows strings, template literals and regular-expression literals.
function codeOf(src) {
  let out = "", i = 0, last = "";
  const n = src.length;
  const regexOk = () => last === "" || "(,=:[!&|?{};+-*%<>~^".includes(last) || /(?:^|[^\w$.])(?:return|typeof|case|void|delete|in|of)$/.test(out);
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") { while (i < n && src[i] !== "\n") i++; continue; }
    if (c === "/" && d === "*") { const e = src.indexOf("*/", i + 2); i = e < 0 ? n : e + 2; out += " "; continue; }
    if (c === "\"" || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1); i = j + 1; last = c; continue;
    }
    if (c === "`") {
      let j = i + 1, depth = 0;
      while (j < n && !(src[j] === "`" && depth === 0)) {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "$" && src[j + 1] === "{") { depth++; j += 2; continue; }
        if (src[j] === "}" && depth > 0) depth--;
        j++;
      }
      out += src.slice(i, j + 1); i = j + 1; last = "`"; continue;
    }
    if (c === "/" && regexOk()) {
      let j = i + 1, inClass = false;
      while (j < n && src[j] !== "\n" && (inClass || src[j] !== "/")) { if (src[j] === "\\") j++; else if (src[j] === "[") inClass = true; else if (src[j] === "]") inClass = false; j++; }
      j++;
      while (/[a-z]/.test(src[j] ?? "")) j++;
      out += src.slice(i, j); i = j; last = ")"; continue;
    }
    out += c;
    if (!/\s/.test(c)) last = c;
    i++;
  }
  return out;
}

// what a source file uses from the checker's module and from the property runner: problems, each a short sentence
function independenceProblems(src) {
  const code = codeOf(src);
  const problems = [];
  const names = (list) => list.split(",").map((s) => s.trim()).filter(Boolean).map((s) => s.split(/\s*(?::|\bas\b)\s*/)[0].trim());
  const cd = escapeRe(CD);
  // the two approved forms: a static import and a destructuring of importRT, each naming checkResult alone
  const approved = [
    new RegExp(`\\bimport\\s*\\{([^}]*)\\}\\s*from\\s*(["'\`])[^"'\`]*${cd}\\.mjs\\2`, "g"),
    new RegExp(`\\b(?:const|let|var)\\s*\\{([^}]*)\\}\\s*=\\s*await\\s+importRT\\(\\s*(["'\`])bin/${cd}\\.mjs\\2\\s*\\)`, "g"),
  ];
  let rest = code;
  for (const re of approved) {
    for (const m of code.matchAll(re)) {
      const used = names(m[1]);
      if (used.length !== 1 || used[0] !== "checkResult") problems.push(`takes ${used.join(", ") || "nothing"} from the checker's module`);
    }
    rest = rest.replace(re, "");
  }
  if (rest.includes(CD)) problems.push("refers to the checker's module in a form other than a static import or a destructured importRT of checkResult");
  const fcRunner = new RegExp(`\\bfc\\s*\\.\\s*(?:${["assert", "check"].join("|")})\\b|\\bfc\\s*\\[`);
  if (fcRunner.test(code)) problems.push("calls a fast-check runner outside pbt.mjs");
  if (new RegExp(`\\bfc\\s*\\.\\s*(?:async)?[Pp]roperty\\b`).test(code)) problems.push("builds a property outside runProperty");
  if (new RegExp(`(?:from|import\\s*\\(|require\\s*\\()\\s*["'\`]${escapeRe(FC)}["'\`]`).test(code)) problems.push("imports the property library directly instead of through pbt.mjs");
  return problems;
}

t("P-6.6 this file uses nothing from the checker's module but checkResult, and calls no fast-check runner", (ctx, end) => {
  const src = fs.readFileSync(SELF, "utf8");
  assert.deepEqual(independenceProblems(src), []);
  assert.ok(codeOf(src).includes(`importRT("bin/${CD}.mjs")`), "the approved import is the one this file makes");
  // the scanner does reject each way of reaching around the rule
  const imp = (names, from = `../bin/${CD}.mjs`) => `import { ${names} } from "${from}";\n`;
  const rt = (names) => `const { ${names} } = await importRT("bin/${CD}.mjs");\n`;
  const good = [imp("checkResult"), rt("checkResult"), rt("checkResult: judgeIt"), `// ${CD} nonRunReason\n${rt("checkResult")}`, `const x = "${F} is a word";\n`, `const sample = ${F}.sample(arb, 3);\n`];
  for (const s of good) assert.deepEqual(independenceProblems(s), [], s);
  const bad = [
    imp("nonRunReason"), imp("checkResult, nodeFileEntries"), imp("checkResult as c, passedWithoutRunning"), imp("*"), `import * as cd from "../bin/${CD}.mjs";\n`,
    `import cd from "../bin/${CD}.mjs";\n`, `import cd, { checkResult } from "../bin/${CD}.mjs";\n`,
    rt("checkResult, nonRunReason"), rt("nonRunReason"), rt("checkResult, nodeFileEntries: nfe"), `const cd = await importRT("bin/${CD}.mjs");\n`,
    `const { checkResult } = await import("../bin/${CD}.mjs");\n`, `const m = await importRT("bin/" + "${CD}.mjs");\nconst x = m.nodeFileEntries;\n`,
    `const text = fs.readFileSync("bin/${CD}.mjs", "utf8");\n`, `const cd = require("../bin/${CD}.mjs");\n`, `await importRT(\`bin/\${"${CD}"}.mjs\`).then((m) => m.nonRunReason);\n`,
    `${F}.${"assert"}(${F}.${"property"}(${F}.nat(), () => true));\n`, `${F}.${"check"}(prop);\n`, `${F} .  ${"assert"}(p)`, `${F}.${"asyncProperty"}(a, b)`, `const run = ${F}["${"assert"}"];`,
    `import fc from "${FC}";\n`, `import { fc } from "${FC}";\n`, `const fc = await import("${FC}");\n`,
  ];
  for (const s of bad) assert.notDeepEqual(independenceProblems(s), [], s);
  // the scanner reads code, not comments or the text of a comment-like string
  assert.deepEqual(independenceProblems(`// import { nonRunReason } from "../bin/${CD}.mjs"\n/* ${F}.${"assert"}(x) */\n`), []);
  assert.notDeepEqual(independenceProblems(`const s = "//"; import { nonRunReason } from "../bin/${CD}.mjs";\n`), []);
  assert.notDeepEqual(independenceProblems(`const re = /["']/; import { nonRunReason } from "../bin/${CD}.mjs";\n`), []);
  end();
});

// ---- P-6.7 R-env: the environment pins the suite, and a value outside the rules throws, naming the variable
const copyDir = (ctx, { marker = true } = {}) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zero-test-copy-")));
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (marker) fs.writeFileSync(path.join(dir, COPY_MARKER), "");
  return dir;
};
// R-child: every child starts from childEnv() (helpers/node-report.mjs), which never passes on an override that could point it at another checkout

t("P-6.7 a bad RT_PBT_RUNS, RT_PBT_SEED, RT_PBT_PATH or RT_TRACKER_ROOT throws, naming the variable", (ctx, end) => {
  const throwsNaming = (env, name) => assert.throws(() => readPbtEnv(env), (e) => e.message.includes(name), JSON.stringify(env));
  for (const v of ["0", "-1", "abc", "1.5", "", "1e3", "0x10", " 3"]) throwsNaming({ RT_PBT_RUNS: v }, "RT_PBT_RUNS");
  for (const v of ["x", "", "1.5", "NaN", "0x1", "99999999999999999999"]) throwsNaming({ RT_PBT_SEED: v }, "RT_PBT_SEED");
  for (const [name, v] of [["RT_PBT_PATH", "1:1:4"], ["RT_PBT_NO_SHRINK", "1"], ["RT_PBT_PROPERTY", "P1"]]) throwsNaming({ [name]: v }, name); // only with RT_PBT_SEED
  throwsNaming({ RT_PBT_SEED: "5", RT_PBT_PATH: "a:b" }, "RT_PBT_PATH");
  throwsNaming({ RT_PBT_SEED: "5", RT_PBT_NO_SHRINK: "yes" }, "RT_PBT_NO_SHRINK");
  throwsNaming({ RT_PBT_SEED: "5", RT_PBT_PROPERTY: "" }, "RT_PBT_PROPERTY");
  // what is accepted
  assert.deepEqual(readPbtEnv({}), { ...readPbtEnv({}), seed: undefined, runs: undefined, path: undefined, noShrink: false, property: undefined });
  assert.deepEqual(
    (({ seed, runs, path: p, noShrink, property: prop }) => ({ seed, runs, p, noShrink, prop }))(readPbtEnv({ RT_PBT_SEED: "-7", RT_PBT_RUNS: "12", RT_PBT_PATH: "12:0:3", RT_PBT_NO_SHRINK: "1", RT_PBT_PROPERTY: "P1" })),
    { seed: -7, runs: 12, p: "12:0:3", noShrink: true, prop: "P1" });
  // RT_TRACKER_ROOT: not without RT_ALLOW_TRACKER_ROOT=1, and then only a private copy under os.tmpdir() holding the marker
  const copy = copyDir(ctx);
  throwsNaming({ RT_TRACKER_ROOT: copy }, "RT_TRACKER_ROOT");
  throwsNaming({ RT_TRACKER_ROOT: copy, RT_ALLOW_TRACKER_ROOT: "0" }, "RT_TRACKER_ROOT");
  throwsNaming({ RT_TRACKER_ROOT: copy, RT_ALLOW_TRACKER_ROOT: "true" }, "RT_TRACKER_ROOT");
  assert.equal(readPbtEnv({ RT_TRACKER_ROOT: copy, RT_ALLOW_TRACKER_ROOT: "1" }).trackerRoot, copy);
  throwsNaming({ RT_TRACKER_ROOT: copyDir(ctx, { marker: false }), RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT"); // a directory without the marker
  throwsNaming({ RT_TRACKER_ROOT: path.join(copy, "missing"), RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT");
  throwsNaming({ RT_TRACKER_ROOT: os.tmpdir(), RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT"); // the temp dir itself is not a copy
  // another git checkout, as a developer shell would leave in the environment: refused even with the marker outside the temp dir
  const checkout = copyDir(ctx, { marker: false });
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: checkout, env: childEnv() }).status, 0);
  throwsNaming({ RT_TRACKER_ROOT: checkout, RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT");
  throwsNaming({ RT_TRACKER_ROOT: path.resolve(HERE, ".."), RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT"); // this checkout's tracker is not under os.tmpdir()
  throwsNaming({ RT_TRACKER_ROOT: path.resolve(HERE, "..", "bin"), RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT");
  // a symlink in the temp dir to a checkout is refused: the real path decides
  const link = path.join(copy, "link");
  fs.symlinkSync(path.resolve(HERE, ".."), link);
  throwsNaming({ RT_TRACKER_ROOT: link, RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT");
  end();
});

t("P-6.7 the suite itself throws on a bad value, in a fresh process", (ctx, end) => {
  const cases = [
    [{ RT_PBT_RUNS: "0" }, "RT_PBT_RUNS"], [{ RT_PBT_RUNS: "-1" }, "RT_PBT_RUNS"], [{ RT_PBT_RUNS: "abc" }, "RT_PBT_RUNS"], [{ RT_PBT_SEED: "x" }, "RT_PBT_SEED"],
    [{ RT_PBT_PATH: "1:2" }, "RT_PBT_PATH"], [{ RT_TRACKER_ROOT: copyDir(ctx) }, "RT_TRACKER_ROOT"],
    [{ RT_TRACKER_ROOT: copyDir(ctx, { marker: false }), RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT"],
  ];
  for (const [env, name] of cases) {
    const r = spawnSync(process.execPath, [SELF], { cwd: HERE, env: childEnv(env), encoding: "utf8", timeout: 60000 });
    assert.notEqual(r.status, 0, `${JSON.stringify(env)} did not make the suite fail`);
    assert.ok(`${r.stdout}${r.stderr}`.includes(name), `${JSON.stringify(env)}: the output does not name ${name}\n${r.stderr}`);
    assert.ok(!`${r.stdout}`.includes("✔ P-6"), "no test ran");
  }
  // a private copy is honoured, and the runner follows it
  const copy = copyDir(ctx);
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import { RT_TRACKER_ROOT } from ${JSON.stringify(new URL("./helpers/pbt.mjs", import.meta.url).href)}; console.log(RT_TRACKER_ROOT);`],
    { cwd: HERE, env: childEnv({ RT_TRACKER_ROOT: copy, RT_ALLOW_TRACKER_ROOT: "1" }), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), copy);
  end();
});

const REMOVED_FROM_CHILDREN = ["RT_TRACKER_ROOT", "RT_ALLOW_TRACKER_ROOT", "RT_TD", "RT_IMPL_SEQ_DIR", "NODE_TEST_CONTEXT"];
t("P-6.7 every child runner helper removes RT_TRACKER_ROOT, RT_ALLOW_TRACKER_ROOT, RT_TD, RT_IMPL_SEQ_DIR and NODE_TEST_CONTEXT from the child's environment", (ctx, end) => {
  // the helper itself, on a made-up environment
  const dirty = { PATH: "/usr/bin", KEEP_ME: "1", RT_PBT_SEED: "3", GIT_DIR: "/x", ...Object.fromEntries(REMOVED_FROM_CHILDREN.map((k) => [k, "x"])) };
  const clean = childEnv({ ADDED: "2" }, dirty);
  for (const k of REMOVED_FROM_CHILDREN) assert.equal(k in clean, false, `${k} reached the child`);
  assert.deepEqual([clean.PATH, clean.KEEP_ME, clean.ADDED, "RT_PBT_SEED" in clean, "GIT_DIR" in clean], ["/usr/bin", "1", "2", false, false]);
  // nodeReportLog, which spawns `node --test`, under a polluted environment: the fixture reports what it inherited (NODE_TEST_CONTEXT is
  // the runner's own, set for a test file by `node --test`, so the file is checked through the run: a child that inherited it would
  // not print a TAP summary at all)
  const saved = Object.fromEntries(REMOVED_FROM_CHILDREN.map((k) => [k, process.env[k]]));
  try {
    for (const k of REMOVED_FROM_CHILDREN) process.env[k] = k === "NODE_TEST_CONTEXT" ? "child-v8" : "/polluted";
    const title = "inherited:${JSON.stringify(Object.keys(process.env).filter((k) => /^RT_/.test(k)))}";
    const fixture = `import { test } from "node:test";\ntest(\`${title}\`, () => {});\n`;
    for (const reporter of ["tap", "spec"]) {
      const run = nodeReportLog(ctx, { fixtures: { "env.test.mjs": fixture }, args: ["env.test.mjs"], reporter });
      const text = fs.readFileSync(run.log, "utf8");
      assert.match(text, /inherited:\[\]/, `${reporter}: an RT_ variable reached the test file`);
      assert.match(text, /(?:^|\n)(?:# tests 1|ℹ tests 1)\b/, `${reporter}: the child printed the runner's own summary`);
    }
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  // every process this step's tests and helpers start gets its environment from childEnv
  const spawners = ["zero-test-property.test.mjs", "s01-out.test.mjs", "golden-fixtures.test.mjs", "helpers/s01-out.mjs", "helpers/node-report.mjs"];
  const call = new RegExp(`\\b(?:${["spawn", "Sync"].join("")}|${["exec", "FileSync"].join("")}|${["spa", "wn"].join("")})\\(`, "g");
  let calls = 0;
  for (const file of spawners) {
    const code = codeOf(fs.readFileSync(path.join(HERE, file), "utf8"));
    for (const m of code.matchAll(call)) {
      let depth = 0, i = m.index + m[0].length - 1;
      const start = i;
      for (; i < code.length; i++) { if (code[i] === "(") depth++; else if (code[i] === ")" && --depth === 0) break; }
      const text = code.slice(start, i + 1);
      if (/^\(\s*(?:"git"|process\.execPath|"node")/.test(text) === false && !/env/.test(text)) continue; // not a child process of ours
      calls++;
      const viaShorthand = /\benv\b(?!:)/.test(text) && /\b(?:const|let)\s+env\s*=\s*childEnv\(/.test(code);
      assert.ok(/\benv:\s*(?:childEnv\(|GIT_ENV\(\))/.test(text) || viaShorthand, `${file}: a child process whose environment does not come from childEnv: ${text.slice(0, 100)}`);
    }
  }
  assert.ok(calls >= 8, `${calls} child process calls checked`);
  end();
});

// ---- P-6.8 R-child's count rules, applied by runProperty
const SUM = fc.array(fc.nat(100));
const sumBelow = (limit) => (xs) => xs.reduce((a, b) => a + b, 0) < limit;

t("P-6.8 a passing full run evaluates exactly its run count, a failing run reports a counterexample, a saved-path replay evaluates one case", (ctx, end) => {
  const pass = checkWith({}, "count-pass", SUM, sumBelow(1e9), { seed: 7, numRuns: 37 });
  assert.deepEqual([pass.failed, pass.evaluated], [false, 37]);
  assert.equal(checkWith({ runs: 5 }, "count-env", SUM, sumBelow(1e9), { seed: 7, numRuns: 37 }).evaluated, 5, "RT_PBT_RUNS overrides the run count");

  const fail = checkWith({}, "count-fail", SUM, sumBelow(150), { seed: 42, numRuns: 100 });
  assert.equal(fail.failed, true);
  assert.ok(fail.evaluated >= 1 && fail.evaluated < 100, `a failing run stops early (evaluated ${fail.evaluated})`);
  assert.ok(Array.isArray(fail.counterexample) && sumBelow(150)(fail.counterexample) === false, "the counterexample fails the predicate");
  assert.ok(fail.shrunk > 0 && fail.path);
  assert.equal(checkWith({}, "count-fail", SUM, sumBelow(150), { seed: 42, numRuns: 100 }).path, fail.path, "the same seed fails the same way");

  // the saved path, with shrinking off: exactly one case, and the shrunk counterexample
  const replay = checkWith({ seed: 42, path: fail.path, noShrink: true }, "count-replay", SUM, sumBelow(150), { numRuns: 100 });
  assert.equal(replay.failed, true);
  assert.equal(replay.evaluated, 1);
  assert.deepEqual(replay.counterexample, fail.counterexample);
  // the same seed without the path reports the unshrunk first failure, which differs from the shrunk one
  const first = checkWith({ seed: 42, noShrink: true }, "count-first", SUM, sumBelow(150), { numRuns: 100 });
  assert.equal(first.failed, true);
  assert.notDeepEqual(first.counterexample, fail.counterexample);
  assert.ok(first.counterexample.length > fail.counterexample.length || first.counterexample.reduce((a, b) => a + b, 0) > fail.counterexample.reduce((a, b) => a + b, 0));
  // with the path and shrinking on, the replay shrinks from there
  const shrinking = checkWith({ seed: 42, path: fail.path }, "count-replay-shrink", SUM, sumBelow(150), { numRuns: 100 });
  assert.equal(shrinking.failed, true);
  assert.ok(shrinking.evaluated >= 1);
  // a replay whose case no longer fails is a pass that evaluated something
  const healed = checkWith({ seed: 42, path: fail.path, noShrink: true }, "count-healed", SUM, sumBelow(1e9), { numRuns: 100 });
  assert.equal(healed.failed, false);
  assert.equal(healed.evaluated, 1, "a healed saved case is evaluated once");
  // and the predicate really is called once for it, whatever the runner counts
  let calls = 0;
  const probe = checkWith({ seed: 42, path: fail.path, noShrink: true }, "count-probe", SUM, () => { calls++; return true; }, { numRuns: 100 });
  assert.deepEqual([probe.failed, probe.evaluated, calls], [false, 1, 1]);
  end();
});

t("P-6.8 with RT_PBT_PROPERTY set only that property is registered, and the first class of a failure is kept", (ctx, end) => {
  const cfg = readPbtEnv({ RT_PBT_SEED: "1", RT_PBT_PROPERTY: "P1" });
  assert.equal(selected("P1", cfg), true);
  assert.equal(selected("P2", cfg), false);
  assert.equal(selected("P1-ordinary", cfg), false);
  assert.equal(selected("anything", readPbtEnv({})), true);
  // a control that has to fail but holds is an error, and a property that fails reports it
  assert.throws(() => runProperty("count-control", SUM, sumBelow(1e9), { expectFailure: true, numRuns: 20 }), /expected to fail/);
  assert.equal(runProperty("count-control", SUM, sumBelow(150), { expectFailure: true, numRuns: 100, seed: 42 }).failed, true);
  // classPreserving: a candidate of another class counts as a pass, the first failure's class is kept
  const kept = classPreserving((n) => n < 10, (n) => (n % 2 ? "odd" : "even"));
  assert.equal(kept(11), false);
  assert.equal(kept(12), true, "an even failure is another class");
  assert.equal(kept(13), false);
  assert.equal(kept(5), true, "a passing value passes");
  assert.equal(kept.firstClass, "odd");
  // the error of a failing property says so, which is what tells a known issue that still fails from one that is broken
  const failing = (() => { try { runProperty("count-marked", SUM, sumBelow(150), { numRuns: 100, seed: 42 }); } catch (e) { return e; } return null; })();
  assert.equal(failing?.pbtFailed, true);
  end();
});

t("P-6.8 the guard credits a body only when it reached its last statement, so an early return fails it", async (ctx, end) => {
  const g = execGuard();
  const reached = g.wrap("reached", (c, done) => { assert.ok(true); done(); });
  const early = g.wrap("early", (c, done) => { if (c.early) return; assert.ok(true); done(); });
  const never = g.wrap("never", () => {});
  g.wrap("not run", () => {});
  await reached({});
  await assert.rejects(early({ early: true }), /returned before its last statement/, "an early return fails its own test");
  await assert.rejects(never({}), /never called end/);
  assert.deepEqual(g.problems(), ["early", "never", "not run"], "and the guard lists it, with the test that never ran");
  await early({}); // the same body run to its end
  assert.deepEqual(g.problems(), ["never", "not run"]);
  // a skipped test is a problem unless the skip is expected
  const skipped = execGuard();
  skipped.wrap("skipped", () => {}, { skip: true });
  assert.deepEqual(skipped.problems(), ["skipped"]);
  assert.deepEqual(skipped.problems((name) => name === "skipped"), []);
  // a known-issue property counts only when it ran and either failed with a counterexample or held; a broken one does not
  const k = execGuard();
  for (const name of ["k-failed", "k-held", "k-broken", "k-missing"]) k.wrap(name, () => {});
  const outcomes = new Map([["k-failed", "failed"], ["k-held", "held"], ["k-broken", "broken"]]);
  assert.deepEqual(guardProblems(k, outcomes, ["k-failed", "k-held", "k-broken", "k-missing"]), ["k-broken", "k-missing"]);
  assert.deepEqual(guardProblems(k, outcomes, []), ["k-failed", "k-held", "k-broken", "k-missing"], "an ordinary declared test that did not finish is a problem");
  end();
});

// ---- P-6.11 every property in this file went through runProperty
t("P-6.11 every property in this file runs through runProperty, and no fast-check runner is called outside pbt.mjs", (ctx, end) => {
  assert.deepEqual([...startedProperties].filter((name) => !ranProperties.has(name)), [], "a property whose body ran but never went through runProperty");
  const src = fs.readFileSync(SELF, "utf8");
  // every property call site registers one property, and each is registered unless RT_PBT_PROPERTY narrows the file to one
  const sites = [...codeOf(src).matchAll(/^property\(\s*"P-6\.\d+"/gm)].length;
  assert.ok(sites >= 8, `${sites} property call sites`);
  if (!process.env.RT_PBT_PROPERTY) assert.equal(declaredProperties.length, sites);
  else assert.ok(declaredProperties.length <= 1);
  assert.deepEqual(independenceProblems(src), []);
  const pbt = fs.readFileSync(path.join(HERE, "helpers", "pbt.mjs"), "utf8");
  const run = new RegExp(`\\bfc\\.${["check"].join("")}\\(`);
  assert.ok(run.test(pbt), "pbt.mjs holds the one place that runs a property");
  assert.ok(!new RegExp(`\\bfc\\.${["assert"].join("")}\\(`).test(codeOf(pbt)), "and it calls no assert-style runner either");
  end();
});

// R-exec: every declared test reached its last statement. A known-issue todo is excused when it ran and failed with a counterexample or held.
test("guard: executed-count", () => {
  assert.deepEqual(guardProblems(guard, knownIssueOutcome, todoTitles), [], "declared tests that did not run to their last assertion");
  for (const title of todoTitles) assert.ok(ranProperties.has(title.replace(/^P-6\.\d+ /, "")), `${title}: the known-issue property did not run`);
  assert.ok(guard.declared.length >= 8, `${guard.declared.length} declared tests`);
});
