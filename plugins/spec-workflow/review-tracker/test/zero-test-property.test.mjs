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
import { checkWith, classPreserving, COPY_MARKER, fc, importRT, makeTrackerCopy, readPbtEnv, RECEIPTS, runProperty, selected, trackerRoot, UNSELECTED } from "./helpers/pbt.mjs";
import { childEnv, execGuard, nodeReportLog } from "./helpers/node-report.mjs";

const { checkResult } = await importRT("bin/check-delta.mjs");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);

// ---- the run model
// A run: { reporter, kind, wrap, scripted, pipefail, strict, exit, shape, patterns, verbose, files }.
//   reporter  who printed the log (REPORTERS below)
//   kind      the check's kind tag: a test kind, another kind, or "untagged"
//   wrap      which way of wrapping or relaying the command (WRAPS)
//   scripted  whether the case gives a script wrapper (`npm test`, `npm run test`, `make test`, `./scripts/run-tests.sh`) what makes it
//             run the inner command: a package.json `scripts.test`, a Makefile `test:` target or the script file, that names it. A
//             script wrapper without it prints the runner's own "missing script" error and runs no test.
//   pipefail  whether a pipe wrapper (`| cat`, `| tee`) is emitted with `set -o pipefail`: without it the pipe's exit is the last
//             program's (0), not the inner command's
//   strict    whether the check is run with require_ran
//   shape     "log": the runner ran and printed its report; "no-summary": it died before printing any result (only a banner)
//   patterns  name filters the generator draws; only the ones the emitted command carries apply (FILTERS): Node one
//             `--test-name-pattern` each, `go test -run <re>`, jest and vitest `-t <re>`, mocha `--grep <re>`. A command without the
//             flag runs every test (a plain `go test ./...` runs them all). A test runs only when its name matches one of them (any
//             match, as a regular expression); a Go test's name is `Test_<title with _>`.
//   verbose   go test -v
//   files     [{ name, kind: "tests"|"none", cached, tests: [{ title, outcome }] }]: a "tests" file registers its tests, which run (or are
//             skipped, pending, todo, or replayed from the cache) when their name passes the filters; a file whose tests all fail the
//             filters is reported as one passing entry named after the file (viewOf calls it "filtered"); a "none" file registers no
//             test, and Node reports it the same way.
//   outcome   pass | fail | skip | todo (Node) | pending (rspec, mocha)
const NODE = ["node-tap", "node-spec"];
const REPORTER_NAMES = ["node-tap", "node-spec", "pytest", "jest", "vitest", "go", "cargo", "unittest", "rspec", "mocha"];
const EXTRA = { "node-tap": ["skip", "todo"], "node-spec": ["skip", "todo"], rspec: ["pending"], mocha: ["pending"] };
const extraOf = (reporter) => EXTRA[reporter] ?? ["skip"];
const KINDS = ["behavioral_test", "regression_check", "static_assertion", "manual_evidence", "untagged"];
const TEST_KINDS = ["behavioral_test", "regression_check"];

// The name filters the generator uses: plain words, an anchor, a wildcard, an alternation and a /re/i literal (Node only)
const PATTERNS = ["keep", "^keep", "k.*p", "ke+p|drop", "/KEEP/i"];
const PLAIN_PATTERNS = PATTERNS.filter((p) => !p.startsWith("/"));
// Which reporters' emitted commands can carry a name filter, the flag they carry it in, how many they take (a runner that takes one
// flag uses the last), and the name a filter is matched against.
const testId = (x) => x.title.replace(/ /g, "_");
const FILTERS = {
  "node-tap": { flag: (p) => `--test-name-pattern="${p}"`, max: 2, nameOf: (x) => x.title, patterns: PATTERNS },
  "node-spec": { flag: (p) => `--test-name-pattern="${p}"`, max: 2, nameOf: (x) => x.title, patterns: PATTERNS },
  go: { flag: (p) => `-run "${p}"`, max: 1, nameOf: (x) => `Test_${testId(x)}`, patterns: PLAIN_PATTERNS },
  jest: { flag: (p) => `-t "${p}"`, max: 1, nameOf: (x) => x.title, patterns: PLAIN_PATTERNS },
  vitest: { flag: (p) => `-t "${p}"`, max: 1, nameOf: (x) => x.title, patterns: PLAIN_PATTERNS },
  mocha: { flag: (p) => `--grep "${p}"`, max: 1, nameOf: (x) => x.title, patterns: PLAIN_PATTERNS },
};
// the regular expression of one filter value (Node also takes a /re/flags literal)
const patternRe = (p) => { const m = /^\/(.*)\/([a-z]*)$/.exec(p); return m ? new RegExp(m[1], m[2]) : new RegExp(p); };
// the filters the run's emitted command carries
const patternsOf = (run) => (FILTERS[run.reporter] ? run.patterns.slice(0, FILTERS[run.reporter].max) : []);
const runsTest = (run, x) => { const ps = patternsOf(run); return ps.length === 0 || ps.some((p) => patternRe(p).test(FILTERS[run.reporter].nameOf(x))); };
// the run as the runner saw it: tests the filters drop are never reported, and a file left with none is the "filtered" entry
const viewOf = (run) => ({ ...run, files: run.files.map((f) => {
  if (f.kind !== "tests") return f;
  const kept = f.tests.filter((x) => runsTest(run, x));
  return kept.length ? { ...f, tests: kept } : { ...f, kind: "filtered" };
}) });

const liveFiles = (run) => viewOf(run).files.filter((f) => f.kind === "tests");
const liveTests = (run) => liveFiles(run).flatMap((f) => f.tests);
const countOf = (tests, outcome) => tests.filter((x) => x.outcome === outcome).length;
const failedOf = (run) => countOf(liveTests(run), "fail");

// The cases ordinary mode accepts although no test body ran (known issue KI-2): the todo property covers exactly these
const KNOWN_ISSUE_CASES = ["all-skipped", "all-pending", "cached"];

// What a wrapper does to the command and to what it reports. kind "script": the wrapper replaces the command by a script that has to
// name it (supportOf); "pipe": the exit is the inner command's only with `set -o pipefail`; "inline": the inner command and its exit
// are kept as they are. WRAPS holds the wrappers; WRAP_ERRORS what a script wrapper prints (and exits with) when its script is missing.
const WRAP_ERRORS = {
  package: { exit: 1, log: "npm error Missing script: \"test\"\nnpm error\nnpm error To see a list of scripts, run:\nnpm error   npm run\n" },
  make: { exit: 2, log: "make: *** No rule to make target 'test'.  Stop.\n" },
  file: { exit: 127, log: "sh: ./scripts/run-tests.sh: No such file or directory\n" },
};
const wrapOf = (run) => WRAPS[run.wrap % WRAPS.length];
// The wrapper's inner command, as resolveCommand reads it from the generated command and the files it points to (null: a script wrapper
// whose script is not there). Nothing else in this file decides what a wrapped command runs or what it prints.
const innerRuns = (run) => resolutionOf(run).inner !== null;
// the exit the wrapped command reports for the inner command's exit
const wrappedExit = (run, inner) => (!innerRuns(run) ? WRAP_ERRORS[wrapOf(run).script].exit : wrapOf(run).kind === "pipe" && !run.pipefail ? 0 : inner);
const exitKept = (run) => wrapOf(run).kind !== "pipe" || run.pipefail === true;

// modelOf(run): what the run model says about a generated run, from the run alone.
//   qualifying   test bodies that actually executed on this invocation: a passed or failed test, whose name the filters in the
//                emitted command let through, of a file the runner ran, not skipped, pending, todo or replayed from a cache; none when
//                the runner died before printing its result or a script wrapper had no script to run
//   zeroCase     why nothing qualifies (null when something does)
//   nodeReport   the log is Node's own report
//   eligible     for P1 in require_ran mode: nothing qualifies, and either the log is Node's report (every kind) or the kind is a
//                test kind (every reporter)
//   eligibleOrdinary / knownIssue   the same, split by whether the case is one of KNOWN_ISSUE_CASES
//   maskedFailure  a pipe without pipefail hides the failure of a test that ran (exit 0 although a test failed)
//   cls          the failure class a shrink must keep
export function modelOf(run) {
  // the runner is the one the resolved command is (a script wrapper: the one its script runs), never the one the generator drew
  const { inner, runner } = resolutionOf(run), eff = effOf(run);
  const died = run.shape === "no-summary";
  const view = viewOf(eff);
  const ran = runner !== null;
  const qualifying = died || !ran ? 0 : view.files.filter((f) => f.kind === "tests" && !f.cached).reduce((n, f) => n + countOf(f.tests, "pass") + countOf(f.tests, "fail"), 0);
  let zeroCase = null;
  if (qualifying === 0) {
    const total = liveTests(eff).length;
    if (inner === null) zeroCase = "wrapper-missing";
    else if (!ran) zeroCase = "no-runner";
    else if (died) zeroCase = "missing-summary";
    else if (total === 0) zeroCase = view.files.some((f) => f.kind === "filtered") ? "filtered" : "zero";
    else if (liveFiles(eff).some((f) => f.cached)) zeroCase = "cached";
    else zeroCase = EXTRA[runner]?.includes("pending") ? "all-pending" : "all-skipped";
  }
  const nodeReport = ran && NODE.includes(runner) && !died;
  const eligible = qualifying === 0 && (nodeReport || TEST_KINDS.includes(run.kind));
  const known = zeroCase !== null && KNOWN_ISSUE_CASES.includes(zeroCase);
  // a pipe without pipefail reports the last program's exit (0) although a test that ran failed: its receipt must not be credited
  const maskedFailure = ran && qualifying > 0 && wrapOf(run).kind === "pipe" && run.pipefail !== true && failedOf(eff) > 0;
  return {
    ran, qualifying, zeroCase, nodeReport, eligible, maskedFailure,
    eligibleOrdinary: eligible && !known,
    knownIssue: eligible && known,
    cls: `${nodeReport ? "node" : runner ?? "none"}/${zeroCase ?? "ran"}/${run.kind}`,
  };
}

// the exit of the command the wrapper runs (a command that is no test runner exits 0), and what the wrapped command reports for it
const innerExitOf = (run) => (resolutionOf(run).runner === null ? 0 : run.shape === "no-summary" ? run.exit : failedOf(effOf(run)) ? 1 : 0);
const exitOf = (run) => wrappedExit(run, innerExitOf(run));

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

// The filter flags of a run's emitted command: only a reporter in FILTERS carries any
const filterFlags = (run) => patternsOf(run).map(FILTERS[run.reporter]?.flag);
const nodeCmd = (run, reporter) => ["node", "--test", `--test-reporter=${reporter}`, ...filterFlags(run), ...run.files.map((f) => f.name)].join(" ");
const withFlags = (run, head, tail = "") => [head, ...filterFlags(run), tail].filter(Boolean).join(" ");
const REPORTERS = {
  "node-tap": { build: nodeTap, base: (run) => nodeCmd(run, "tap"), banner: "TAP version 13\n" },
  "node-spec": { build: nodeSpec, base: (run) => nodeCmd(run, "spec"), banner: "" },
  pytest: { build: pytest, base: (run) => `pytest ${run.files.map((f) => f.name).join(" ")}`, banner: "============================= test session starts ==============================\nplatform linux -- Python 3.12.3, pytest-8.1.1\n" },
  jest: { build: jest, base: (run) => withFlags(run, "npx jest"), banner: "Determining test suites to run...\n" },
  vitest: { build: vitest, base: (run) => withFlags(run, "npx vitest run"), banner: " RUN  v1.6.0 /work\n" },
  go: { build: go, base: (run) => withFlags(run, `go test ${verboseOf(run) ? "-v" : ""}`.trim(), "./..."), banner: "go: downloading example.com/dep v1.0.0\n" },
  cargo: { build: cargo, base: () => "cargo test", banner: "   Compiling pkg v0.1.0 (/work)\n    Finished test profile [unoptimized + debuginfo] target(s) in 1.20s\n" },
  unittest: { build: unittest, base: () => "python3 -m unittest", banner: "" },
  rspec: { build: rspec, base: () => "bundle exec rspec", banner: "Run options: include {:focus=>true}\n" },
  mocha: { build: mocha, base: (run) => withFlags(run, "npx mocha"), banner: "" },
};

// What the run printed and the command that ran it. An inline wrapper leaves what the command runs and prints unchanged. A pipe keeps
// the command's exit only with `set -o pipefail`. A script wrapper (npm test, make test, a script) runs the inner command only when the
// case gives it a script that names it (supportOf); without one it prints its own error.
// The shell the model assumes, and the only one any test here starts: bash, resolved on PATH. `set -o pipefail` (the pipe wrappers) is not
// POSIX: dash, which is /bin/sh in the deployment container, refuses it. Nothing here depends on what /bin/sh is.
const MODEL_SHELL = "bash";
const inline = (name, apply) => ({ name, kind: "inline", apply });
const pipe = (name, tail) => ({ name, kind: "pipe", apply: (c, run) => `${run.pipefail ? "set -o pipefail; " : ""}${c} ${tail}` });
const script = (name, which, cmd) => ({ name, kind: "script", script: which, apply: () => cmd });
const WRAPS = [
  inline("none", (c) => c), inline("env", (c) => `env CI=1 ${c}`), inline("assignment", (c) => `CI=1 ${c}`), inline("npx", (c) => `npx --no-install ${c}`),
  inline("c8", (c) => `c8 ${c}`), pipe("cat", "| cat"), pipe("tee", "2>&1 | tee check.out"),
  inline("cd", (c) => `cd pkg && ${c}`), inline("echo", (c) => `${c}; rc=$?; echo done; exit $rc`), inline("set -e", (c) => `set -e; ${c}`),
  inline("timeout", (c) => `timeout 60 ${c}`),
  inline("sh -c", (c) => `sh -c '${c}'`), inline("zsh -c", (c) => `zsh -c '${c}'`), inline("bash -c", (c) => `bash -c '${c}'`),
  script("npm test", "package", "npm test"), script("npm run test", "package", "npm run test"), script("make test", "make", "make test"), script("script", "file", "./scripts/run-tests.sh"),
];
const SCRIPT_WRAPS = WRAPS.map((w, i) => (w.kind === "script" ? i : -1)).filter((i) => i >= 0);
const baseCmd = (run) => REPORTERS[run.reporter].base(run);
const wrappedCmd = (run) => wrapOf(run).apply(baseCmd(run), run);
// The command a script wrapper's script holds: the inner command, or (a case that runs no test runner) a command that is none.
const scriptBody = (run) => run.notRunner ?? baseCmd(run);
// The files a script wrapper reads, as { path: text }: its script holds the command (scriptBody), or (not scripted) holds something else.
const supportOf = (run) => {
  const w = wrapOf(run);
  if (w.kind !== "script") return {};
  if (w.script === "package") return { "package.json": JSON.stringify({ name: "pkg", scripts: run.scripted ? { test: scriptBody(run) } : { lint: "eslint ." } }) };
  if (w.script === "make") return { Makefile: run.scripted ? `test:\n\t${scriptBody(run)}\n` : "build:\n\tcc main.c\n" };
  return run.scripted ? { "scripts/run-tests.sh": `#!/usr/bin/env ${MODEL_SHELL}\n${scriptBody(run)}\n` } : {};
};

// ---- the wrapper resolver: the one place that takes a wrapped command to the command it really runs, from the command text and the
// files it points to (a package.json scripts entry, a Makefile target, a script file). The runner kind of a case and the log it
// produces come from the resolved command alone, through that runner's own builder (runnerOf, logOf). A command that is no test runner
// has no test output; one whose script is missing has none either (resolveCommand gives null).
// Splits at a separator outside quotes (a lone "|" is a pipe, "||" is not one).
function splitTop(text, sep) {
  const parts = [];
  let cur = "", quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { cur += c; if (c === quote) quote = ""; continue; }
    if (c === "'" || c === "\"") { quote = c; cur += c; continue; }
    if (text.startsWith(sep, i) && !(sep === "|" && (text[i + 1] === "|" || text[i - 1] === "|"))) { parts.push(cur); cur = ""; i += sep.length - 1; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts.map((p) => p.trim());
}
const SHELL_NOISE = /^(?:set\s+[-+]\w+(?:\s+\w+)?|rc=\$\?|echo done|exit \$rc)$/;
// the last real line of a script's text: not blank, a comment or the shebang
const lastLine = (text) => text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).at(-1) ?? "";
function resolveCommand(cmd, files = {}, depth = 0) {
  if (depth > 12) return null;
  const text = cmd.trim();
  const again = (next) => resolveCommand(next, files, depth + 1);
  const seq = splitTop(text, ";");
  if (seq.length > 1) { const rest = seq.filter((p) => p && !SHELL_NOISE.test(p)); return rest.length ? again(rest.at(-1)) : ""; }
  const chain = splitTop(text, "&&");
  if (chain.length > 1) { const rest = chain.filter((p) => !/^cd\s/.test(p)); return rest.length ? again(rest.at(-1)) : ""; }
  const pipe = splitTop(text, "|");
  if (pipe.length > 1) return again(pipe[0].replace(/\s*2>&1$/, ""));
  let m;
  if ((m = /^env\s+(?:\w+=\S*\s+)*(?!\w+=)(.+)$/s.exec(text)) || (m = /^\w+=\S*\s+(.+)$/s.exec(text)) || (m = /^npx\s+--no-install\s+(.+)$/s.exec(text))
    || (m = /^c8\s+(.+)$/s.exec(text)) || (m = /^timeout\s+\d+\s+(.+)$/s.exec(text)) || (m = /^(?:sh|zsh|bash)\s+-c\s+'(.*)'$/s.exec(text))) return again(m[1]);
  const scriptNamed = (name) => { try { return JSON.parse(files["package.json"] ?? "{}").scripts?.[name] ?? null; } catch { return null; } };
  if ((m = /^npm\s+(?:test|t)$/.exec(text)) || (m = /^npm\s+run\s+([\w:-]+)$/.exec(text))) { const body = scriptNamed(m[1] ?? "test"); return body === null ? null : again(body); }
  if ((m = /^make\s+([\w-]+)$/.exec(text))) {
    const recipe = new RegExp(`^${m[1]}:[^\\n]*\\n((?:\\t.*(?:\\n|$))+)`, "m").exec(files.Makefile ?? "");
    return recipe === null ? null : again(lastLine(recipe[1]).replace(/^[@-]+/, ""));
  }
  if ((m = /^(?:sh\s+)?\.\/(\S+)$/.exec(text))) return files[m[1]] === undefined ? null : again(lastLine(files[m[1]]));
  return text;
}
// the runner (a REPORTERS name) a resolved command runs, null when it is not a test runner (`node --version`, `node build.mjs`, `echo`). A
// Node run names its reporter: without one the output depends on the terminal, so no output is known for it.
function runnerOf(cmd) {
  if (/^node\s+--test\b/.test(cmd)) return /--test-reporter=tap\b/.test(cmd) ? "node-tap" : /--test-reporter=spec\b/.test(cmd) ? "node-spec" : null;
  if (/^pytest\b/.test(cmd)) return "pytest";
  if (/^(?:npx\s+)?jest\b/.test(cmd)) return "jest";
  if (/^(?:npx\s+)?vitest\s+run\b/.test(cmd)) return "vitest";
  if (/^go\s+test\b/.test(cmd)) return "go";
  if (/^cargo\s+test\b/.test(cmd)) return "cargo";
  if (/^python3?\s+-m\s+unittest\b/.test(cmd)) return "unittest";
  if (/^bundle\s+exec\s+rspec\b/.test(cmd)) return "rspec";
  if (/^(?:npx\s+)?mocha\b/.test(cmd)) return "mocha";
  return null;
}
const resolutions = new Map();
function resolutionOf(run) {
  const cmd = wrappedCmd(run), files = supportOf(run), key = `${cmd}\0${JSON.stringify(files)}`;
  if (!resolutions.has(key)) { const inner = resolveCommand(cmd, files); resolutions.set(key, { inner, runner: inner === null ? null : runnerOf(inner) }); }
  return resolutions.get(key);
}
// the run as its resolved command runs it: the runner the model and the log builders see
const effOf = (run) => { const { runner } = resolutionOf(run); return runner !== null && runner !== run.reporter ? { ...run, reporter: runner } : run; };
// What a command that is no test runner prints, for the few the generator uses (a real shell prints exactly this: see the resolver calibration)
const NON_RUNNERS = { "echo built": "built\n", "echo compiled": "compiled\n", true: "" };
// What the run printed: a script wrapper without its script prints its own error; a command that is no test runner prints its own
// output; a test runner prints what its reporter builder makes of the run. Always decided by the resolved command.
function logOf(run) {
  const { inner, runner } = resolutionOf(run);
  if (inner === null) return WRAP_ERRORS[wrapOf(run).script]?.log ?? "";
  if (runner === null) { if (!(inner in NON_RUNNERS)) throw new Error(`no known output for the command ${JSON.stringify(inner)}`); return NON_RUNNERS[inner]; }
  return run.shape === "no-summary" ? REPORTERS[runner].banner : REPORTERS[runner].build(viewOf(effOf(run)));
}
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
// the name filters a reporter's emitted command can carry: none for a runner without the flag
const patternsFor = (reporter) => {
  const f = FILTERS[reporter];
  if (!f) return fc.constant([]);
  return fc.oneof({ weight: 2, arbitrary: fc.constant([]) }, { weight: 3, arbitrary: fc.uniqueArray(fc.constantFrom(...f.patterns), { minLength: 1, maxLength: f.max }) });
};
const somePatterns = (reporter) => fc.uniqueArray(fc.constantFrom(...FILTERS[reporter].patterns), { minLength: 1, maxLength: FILTERS[reporter].max });

// a file; `cached` only for go, and a cached package replays results that passed
const fileArb = (reporter, kinds, outcomes, titles = title) => fc.record({
  name: fileName,
  kind: fc.constantFrom(...kinds),
  cached: reporter === "go" ? fc.boolean() : fc.constant(false),
  tests: fc.array(fc.record({ title: titles, outcome: fc.constantFrom(...outcomes) }), { minLength: 1, maxLength: 4 }),
}).map((f) => (f.cached && f.kind === "tests" ? { ...f, tests: f.tests.map((x) => (x.outcome === "fail" ? { ...x, outcome: "pass" } : x)) } : { ...f, cached: f.cached && f.kind === "tests" }));
const uniqueFiles = (arb, min, max = 4) => fc.uniqueArray(arb, { minLength: min, maxLength: max, selector: (f) => f.name.slice(f.name.lastIndexOf("/") + 1) });

const common = { kind: fc.constantFrom(...KINDS), wrap: fc.integer({ min: 0, max: WRAPS.length - 1 }), scripted: fc.boolean(), pipefail: fc.boolean(), strict: fc.boolean(), exit: fc.constantFrom(0, 1), verbose: fc.boolean() };
// a run whose wrapper keeps the command and its exit: every script wrapper has its script, every pipe its pipefail
const kept = { scripted: fc.constant(true), pipefail: fc.constant(true) };
const withCommon = (reporter, kindArb, parts) => fc.record({ ...common, kind: kindArb, reporter: fc.constant(reporter), ...parts });

// an arbitrary run: a name filter may drop some or all of the titles; a run that died before its summary has only a banner
const anyRun = fc.constantFrom(...REPORTER_NAMES).chain((reporter) => patternsFor(reporter).chain((patterns) =>
  withCommon(reporter, common.kind, {
    patterns: fc.constant(patterns),
    shape: fc.oneof({ weight: 9, arbitrary: fc.constant("log") }, { weight: 1, arbitrary: fc.constant("no-summary") }),
    files: uniqueFiles(fileArb(reporter, ["tests", "none"], outcomesOf(reporter)), 1),
  })));

// A run that executed nothing, built in one of the ways a run can execute nothing. What qualifies is still decided by modelOf; `keep`
// drops the rare generated run that does not belong to its case (a plain word that a filter happens to match).
const FILTERED_REPORTERS = REPORTER_NAMES.filter((r) => FILTERS[r]);
const noPatterns = () => fc.constant([]);
const ZERO_CASES = {
  // a script wrapper whose script runs something that is no test runner (a build, an echo): no test output, whatever the files hold
  "no-runner": { reporters: REPORTER_NAMES, files: (r) => uniqueFiles(fileArb(r, ["tests", "none"], outcomesOf(r)), 0, 3), patterns: noPatterns, shape: "log",
    extra: { wrap: fc.constantFrom(...SCRIPT_WRAPS), scripted: fc.constant(true), notRunner: fc.constantFrom(...Object.keys(NON_RUNNERS)) } },
  zero: { reporters: REPORTER_NAMES, files: (r) => uniqueFiles(fileArb(r, ["none"], ["pass"]), 0, 3), patterns: noPatterns, shape: "log" },
  // titles no filter in the emitted command lets through: the runner drops every test, whatever the other files hold
  filtered: { reporters: FILTERED_REPORTERS, files: (r) => uniqueFiles(fileArb(r, ["tests", "none"], ["pass", "fail"], plainTitle), 1, 3), patterns: somePatterns, shape: "log", keep: (run) => modelOf(run).zeroCase === "filtered" },
  "no-summary": { reporters: REPORTER_NAMES, files: (r) => uniqueFiles(fileArb(r, ["tests", "none"], outcomesOf(r)), 0, 3), patterns: noPatterns, shape: "no-summary" },
  "all-skipped": { reporters: REPORTER_NAMES.filter((r) => !EXTRA[r]?.includes("pending")), files: (r) => uniqueFiles(fileArb(r, ["tests"], extraOf(r)), 1, 3), patterns: noPatterns, shape: "log" },
  "all-pending": { reporters: ["rspec", "mocha"], files: (r) => uniqueFiles(fileArb(r, ["tests"], ["pending"]), 1, 3), patterns: noPatterns, shape: "log" },
  cached: { reporters: ["go"], files: (r) => uniqueFiles(fileArb(r, ["tests"], ["pass", "skip"]).map((f) => ({ ...f, cached: true })), 1, 3), patterns: noPatterns, shape: "log" },
  // a script wrapper (npm test, make test, a script) whose script the case does not give: the wrapper prints its own error and runs nothing
  "wrapper-missing": { reporters: REPORTER_NAMES, files: (r) => uniqueFiles(fileArb(r, ["tests", "none"], outcomesOf(r)), 0, 3), patterns: patternsFor, shape: "log",
    extra: { wrap: fc.constantFrom(...SCRIPT_WRAPS), scripted: fc.constant(false) } },
};
const zeroRunIn = (c, reporter, kindArb) => withCommon(reporter, kindArb, { ...kept, ...(ZERO_CASES[c].extra ?? {}), patterns: ZERO_CASES[c].patterns(reporter), shape: fc.constant(ZERO_CASES[c].shape), files: ZERO_CASES[c].files(reporter) }).filter(ZERO_CASES[c].keep ?? (() => true));
const zeroRunOf = (cases, kinds = KINDS) => fc.constantFrom(...cases).chain((c) => fc.constantFrom(...ZERO_CASES[c].reporters).chain((reporter) => zeroRunIn(c, reporter, fc.constantFrom(...kinds))));
const zeroRun = zeroRunOf(Object.keys(ZERO_CASES));
const ordinaryZeroRun = zeroRunOf(Object.keys(ZERO_CASES).filter((c) => !KNOWN_ISSUE_CASES.includes(c)));
const knownIssueRun = zeroRunOf(KNOWN_ISSUE_CASES, TEST_KINDS);
const nodeZeroRun = fc.constantFrom(...Object.keys(ZERO_CASES).filter((c) => ZERO_CASES[c].reporters.some((r) => NODE.includes(r)))).chain((c) => fc.constantFrom(...NODE.filter((r) => ZERO_CASES[c].reporters.includes(r))).chain((reporter) =>
  zeroRunIn(c, reporter, common.kind)));
// a Node run with at least one executed test and no failure
const passingNodeRun = fc.constantFrom(...NODE).chain((reporter) => patternsFor(reporter).chain((patterns) =>
  withCommon(reporter, fc.constantFrom("behavioral_test", "regression_check", "static_assertion", "untagged"), {
    ...kept, patterns: fc.constant(patterns), shape: fc.constant("log"),
    files: uniqueFiles(fileArb(reporter, ["tests", "none"], ["pass", "pass", "pass", "skip", "todo"]), 1),
  }))).filter((run) => modelOf(run).qualifying > 0);

// The control row of any run: the same reporter, kind, wrapping, mode and filters, and one test that passed and that the filters let
// through (a filter that no name of this test can match, such as an anchored one for Go, whose names start with "Test_", is left out).
// A script wrapper has its script and a pipe its pipefail, so the exit is the command's. Whatever else is wrong with a row, this one
// has executed tests, so a refusal of it names a row that is invalid for another reason.
const TWIN_TEST = { title: "keep twin", outcome: "pass" };
const TWIN_FILE = { name: "z-twin.test.mjs", kind: "tests", cached: false, tests: [TWIN_TEST] };
const twinOf = (run) => ({ ...run, shape: "log", exit: 0, scripted: true, notRunner: undefined, pipefail: true, files: [TWIN_FILE],
  patterns: run.patterns.filter((p) => !FILTERS[run.reporter] || patternRe(p).test(FILTERS[run.reporter].nameOf(TWIN_TEST))) });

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
const caseOf = (run, cmd = wrappedCmd(run)) => ({ cmd, kind: kindTag(run), log: logOf(run), exit: exitOf(run), strict: run.strict, support: supportOf(run) });
const describeCase = (run, cmd = wrappedCmd(run)) => `cmd ${JSON.stringify(cmd)}${Object.keys(supportOf(run)).length ? `, files ${JSON.stringify(supportOf(run))}` : ""}, kind ${run.kind}${run.strict ? ", require_ran" : ""}, exit ${exitOf(run)}\n${logOf(run)}`;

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
// The known issues this file may mark as a todo, exactly these (the list is closed; the operator approved each, and the plan review
// writes them to .claude/specs/s01-property-reliability.known-issues.md): KI-2 is the all-skipped / all-pending / cached ordinary-mode
// credit, KI-5 is the pipe without pipefail that hides a failed test. A todo naming any other issue is refused, so it fails the run.
const KNOWN_ISSUES = Object.freeze(["KI-2", "KI-5", "KI-37"]);
// The reason a known-issue todo prints after `# TODO` in the TAP output: the issue id, the known-issues file and what the issue is.
const KNOWN_ISSUE_FILE = ".claude/specs/s01-property-reliability.known-issues.md";
const KNOWN_ISSUE_WHAT = Object.freeze({
  "KI-2": "an all-skipped, all-pending or cached log is credited in ordinary mode",
  "KI-5": "a pipe without pipefail that hides a failing test is credited",
  "KI-37": "an untagged check whose command wraps the runner in sh -c, bash -c, zsh -c, make test or a script file is credited where the plain command is refused",
});
const todoReason = (ki) => `known issue ${ki} (${KNOWN_ISSUE_FILE}): ${KNOWN_ISSUE_WHAT[ki]}`;
const todoProblem = (ki) => (KNOWN_ISSUES.includes(ki) ? null : `a todo property names ${JSON.stringify(ki)}, which is not an approved known issue (${KNOWN_ISSUES.join(", ")}; .claude/specs/s01-property-reliability.known-issues.md)`);
function t(name, fn, options = {}) {
  test(name, options, guard.wrap(name, fn));
}
// A property test: registered only when RT_PBT_PROPERTY allows it, and run through runProperty. `todo` marks a known issue: the
// property is expected to fail (it prints its counterexample), which a todo test does not count as a failure. `todo` is the id of an
// approved known issue (KNOWN_ISSUES); any other value, or `true`, throws here, so the whole file fails to run.
function property(pin, name, arb, predicate, { todo = false, ...options } = {}) {
  if (todo) { const problem = todoProblem(todo); if (problem) throw new Error(`${pin} ${name}: ${problem}`); }
  if (!selected(name)) return;
  declaredProperties.push(name);
  const title = `${pin} ${name}`;
  if (todo) todoTitles.push(title);
  test(title, todo ? { todo: todoReason(todo) } : {}, guard.wrap(title, (ctx, end) => {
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
const run1 = (files, patterns = []) => ({ reporter: "node-tap", kind: "behavioral_test", wrap: 0, scripted: true, pipefail: true, strict: false, exit: 0, shape: "log", patterns, verbose: false, files });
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

// ---- the cross-check: what the case itself emitted says how many tests ran. It reads the command the case really runs (resolveCommand:
// for a script wrapper the script the case gave it) and the reporter's own log, with counting code of its own: it shares no function
// with modelOf, viewOf, FILTERS or patternRe, so a model that applies a filter the command does not carry (or drops one it does)
// disagrees with it. The resolver itself is calibrated against a real shell (the resolver calibration test).
// the command the runner was really given, or null when a script wrapper had no script naming it
const emittedCommand = (run, cmd = wrappedCmd(run), files = supportOf(run)) => resolveCommand(cmd, files);
// the test bodies that ran, counted from the emitted command's own filters: a plain command runs every test
function commandCount(run, cmd = emittedCommand(run)) {
  if (cmd === null || runnerOf(cmd) === null || run.shape === "no-summary") return 0;
  const values = [...cmd.matchAll(/(?:--test-name-pattern=|\s-run |\s-t |--grep )"([^"]*)"/g)].map((m) => m[1]);
  const goRun = /\s-run "/.test(cmd);
  let n = 0;
  for (const f of run.files) {
    if (f.kind !== "tests" || f.cached) continue;
    for (const x of f.tests) {
      if (x.outcome !== "pass" && x.outcome !== "fail") continue;
      const name = goRun ? `Test_${x.title.split(" ").join("_")}` : x.title;
      const hit = values.length === 0 || values.some((v) => { const lit = v.match(/^\/(.*)\/([a-z]*)$/); return name.search(lit ? new RegExp(lit[1], lit[2]) : new RegExp(v)) >= 0; });
      if (hit) n++;
    }
  }
  return n;
}
// the test bodies that ran, counted from the reporter's own log (null when the log cannot say: go prints no test without -v)
function logCount(run, log = logOf(run)) {
  const lines = log.split("\n"), files = run.files.map((f) => f.name);
  const runner = resolutionOf(run).runner;
  if (runner === null) return 0;
  const num = (re) => Number(re.exec(log)?.[1] ?? 0);
  const word = (line, w) => Number(new RegExp(`(\\d+) ${w}`).exec(line ?? "")?.[1] ?? 0);
  switch (runner) {
    case "node-tap": return lines.filter((l) => /^(?:not )?ok \d+ - /.test(l) && !/ # (?:SKIP|TODO)$/.test(l) && !files.includes(l.replace(/^(?:not )?ok \d+ - /, ""))).length;
    case "node-spec": return log.split("✖ failing tests:")[0].split("\n").filter((l) => /^[✔✖] .* \([\d.]+ms\)$/.test(l) && !files.includes(l.slice(2).replace(/ \([\d.]+ms\)$/, ""))).length;
    case "pytest": return (lines.find((l) => /^[.Fs]+$/.test(l)) ?? "").replace(/s/g, "").length;
    case "jest": { const l = lines.find((x) => /^Tests:/.test(x)); return word(l, "failed") + word(l, "passed"); }
    case "vitest": { const l = lines.find((x) => /^\s+Tests\s/.test(x)); return word(l, "failed") + word(l, "passed"); }
    case "go": {
      if (!verboseOf(run)) return null;
      let waiting = 0, ran = 0;
      for (const l of lines) {
        if (/^--- (?:PASS|FAIL):/.test(l)) waiting++;
        else if (/^(?:ok|FAIL)\s+\S+\s+(?:\d|\()/.test(l)) { if (!/\(cached\)/.test(l)) ran += waiting; waiting = 0; }
      }
      return ran;
    }
    case "cargo": return lines.filter((l) => /^test \S+ \.\.\. (?:ok|FAILED)$/.test(l)).length;
    case "unittest": return Math.max(0, num(/^Ran (\d+) tests?/m) - num(/skipped=(\d+)/));
    case "rspec": return Math.max(0, num(/(\d+) examples?/) - num(/(\d+) pending/));
    case "mocha": return num(/(\d+) passing/) + num(/(\d+) failing/);
    default: throw new Error(runner);
  }
}

// The resolver against a real shell (MODEL_SHELL, started by name, never /bin/sh): for every wrapper, the command resolveCommand names is the one the shell runs (a marker the inner
// command prints comes back through the wrapper), and a script wrapper without its script prints what WRAP_ERRORS holds and exits with
// the code it holds. A wrapper whose program is not installed here (c8, npx of a command no package has) is checked by the resolver alone.
t("P-6.4 calibration: the wrapper resolver names the command a real shell runs, and a missing script prints what the model says", (ctx, end) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "resolver-calibration-"));
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sh = (cmd) => spawnSync(MODEL_SHELL, ["-c", cmd], { cwd: dir, env: childEnv(), encoding: "utf8", timeout: 60000 });
  const has = (program) => sh(`command -v ${program}`).status === 0;
  const put = (files) => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, "pkg"), { recursive: true });
    for (const [file, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text, { mode: 0o755 }); }
  };
  const INNER = "printf MARKER", seen = { real: 0, resolved: 0 };
  for (const [i, w] of WRAPS.entries()) {
    const run = { ...run1([]), wrap: i, pipefail: true };
    const files = supportOf({ ...run, notRunner: INNER });
    const cmd = w.apply(w.kind === "script" ? w.apply() : INNER, run);
    assert.equal(resolveCommand(cmd, files), INNER, `${w.name}: ${cmd}`);
    seen.resolved++;
    // npx and c8 wrap a program that is no package here: the resolver alone speaks for them; the others need their program installed
    const program = { npx: null, c8: null, timeout: "timeout", "zsh -c": "zsh", "bash -c": "bash", "npm test": "npm", "npm run test": "npm", "make test": "make" }[w.name];
    if (program === null || (program !== undefined && !has(program))) continue;
    put(files);
    const real = sh(cmd);
    assert.equal(real.status, 0, `${w.name}: ${cmd}\n${real.stdout}${real.stderr}`);
    assert.ok(real.stdout.includes("MARKER"), `${w.name}: the shell did not run the command the resolver named\n${real.stdout}${real.stderr}`);
    seen.real++;
    // a script wrapper without its script: the resolver finds none, and the shell prints the model's error and exits with its code
    if (w.kind === "script") {
      const missing = supportOf({ ...run, scripted: false });
      assert.equal(resolveCommand(cmd, missing), null, `${w.name}: no script`);
      put(missing);
      const gone = sh(cmd), phrase = { package: /Missing script: "test"/, make: /No rule to make target/, file: /No such file or directory/ }[w.script];
      assert.equal(gone.status, WRAP_ERRORS[w.script].exit, `${w.name}: the exit of a missing script\n${gone.stdout}${gone.stderr}`);
      assert.match(`${gone.stdout}${gone.stderr}`, phrase);
      assert.match(WRAP_ERRORS[w.script].log, phrase);
    }
  }
  assert.ok(seen.resolved === WRAPS.length && seen.real >= WRAPS.length - 4, JSON.stringify(seen));
  // what a command that is no test runner prints is what the table says
  for (const [command, out] of Object.entries(NON_RUNNERS)) { put({}); assert.equal(sh(command).stdout, out, command); assert.equal(runnerOf(command), null); }
  // spelled-out resolutions: a runner is found through every layer, and a command that runs none is none
  const pkg = (scripts) => ({ "package.json": JSON.stringify({ scripts }) });
  assert.equal(runnerOf(resolveCommand("env CI=1 sh -c 'timeout 60 pytest a.py' | tee out", {})), "pytest");
  assert.equal(runnerOf(resolveCommand("npm run build && npm test", pkg({ build: "tsc", test: "npx jest" }))), "jest");
  assert.equal(runnerOf(resolveCommand("npm test", pkg({ test: "node --version" }))), null);
  assert.equal(runnerOf(resolveCommand("npm test", pkg({ test: "node --test" }))), null, "a Node run that names no reporter has no known output");
  assert.equal(resolveCommand("make test", { Makefile: "build:\n\tcc main.c\n" }), null);
  assert.equal(resolveCommand("make test", { Makefile: "test:\n\t@go test ./...\n" }), "go test ./...");
  assert.equal(resolveCommand("npm run test", pkg({ lint: "eslint ." })), null);
  assert.equal(resolveCommand("./scripts/run-tests.sh", {}), null);
  end();
});

t("P-6.10 modelOf is a pure function of the generated run, and counts what executed", (ctx, end) => {
  const titlesSeen = { matched: 0, dropped: 0 };
  // the generated cases go through runProperty (a calibration run), which leaves the receipt P-6.11 asks for
  runProperty("P-6.10-model-pure", anyRun, (run) => {
    const frozen = JSON.stringify(run);
    const a = modelOf(run), b = modelOf(JSON.parse(JSON.stringify(run)));
    assert.deepEqual(a, b, "the model reads the run only");
    assert.equal(JSON.stringify(run), frozen, "the model does not change the run");
    // counted again here from what the case emitted (see commandCount): a test counts only when the command it ran under lets it through
    if (patternsOf(run).length) for (const x of run.files.flatMap((f) => (f.kind === "tests" ? f.tests : []))) titlesSeen[runsTest(run, x) ? "matched" : "dropped"]++;
    assert.equal(a.qualifying, commandCount(run), `${wrappedCmd(run)}`);
    assert.equal(a.zeroCase === null, a.qualifying > 0);
    return true;
  }, { classOf, numRuns: 300, seed: 6010, context: UNSELECTED });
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
    if (name === "zero") assert.deepEqual([...cases].sort(), ["all-pending", "all-skipped", "cached", "filtered", "missing-summary", "no-runner", "wrapper-missing", "zero"]);
    if (name === "known issue") assert.deepEqual([...cases].sort(), KNOWN_ISSUE_CASES.slice().sort());
    if (name === "ordinary") assert.deepEqual([...cases].sort(), ["filtered", "missing-summary", "no-runner", "wrapper-missing", "zero"]);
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

t("P-6.10 the count modelOf gives is the count the emitted command and the reporter's own log show, for every kind of row", (ctx, end) => {
  const sample = [];
  const seen = { logs: 0, filterFlags: {}, scripts: { backed: 0, missing: 0 }, pipes: { kept: 0, masked: 0 } };
  // the generated cases go through runProperty (a calibration run per generator), which leaves the receipts P-6.11 asks for
  const crossCheck = (run) => {
    sample.push(run);
    const model = modelOf(run), cmd = wrappedCmd(run);
    // the runner the resolved command is, is the one the generator drew for it, and none when the script runs no test runner or is missing
    assert.equal(resolutionOf(run).runner, run.notRunner || !innerRuns(run) ? null : run.reporter, `${cmd}: ${JSON.stringify(supportOf(run))}`);
    assert.equal(commandCount(run), model.qualifying, `the emitted command ${cmd} runs ${commandCount(run)} tests, the model says ${model.qualifying}\n${describeCase(run)}`);
    const logged = logCount(run);
    if (logged !== null) { assert.equal(logged, model.qualifying, `the log shows ${logged} executed tests, the model says ${model.qualifying}\n${describeCase(run)}`); seen.logs++; }
    // the filters in the emitted command are exactly the ones the model applies, and a runner without the flag carries none
    const flags = [...(emittedCommand(run) ?? "").matchAll(/(?:--test-name-pattern=|\s-run |\s-t |--grep )"[^"]*"/g)].length;
    assert.equal(flags, patternsOf(run).length * (innerRuns(run) ? 1 : 0), `${run.reporter}: ${cmd}`);
    if (!FILTERS[run.reporter]) assert.equal(flags, 0, `a ${run.reporter} command carries no name filter: ${cmd}`);
    if (flags) seen.filterFlags[run.reporter] = (seen.filterFlags[run.reporter] ?? 0) + 1;
    // a wrapper keeps the run only with what makes that true
    const w = wrapOf(run);
    if (w.kind === "script") {
      assert.equal(emittedCommand(run) === null, !run.scripted, `${cmd}: its script ${run.scripted ? "names" : "does not name"} the inner command`);
      if (run.scripted) assert.equal(emittedCommand(run), scriptBody(run));
      seen.scripts[run.scripted ? "backed" : "missing"]++;
    }
    if (w.kind === "pipe") {
      assert.equal(cmd.startsWith("set -o pipefail; "), run.pipefail === true, cmd);
      if (run.shape === "log") assert.equal(exitOf(run), run.pipefail ? (failedOf(run) ? 1 : 0) : 0, `a pipe reports the command's exit only with pipefail: ${cmd}`);
      seen.pipes[run.pipefail ? "kept" : "masked"]++;
    }
    return true;
  };
  runProperty("P-6.10-count-crosscheck", anyRun, crossCheck, { classOf, numRuns: 800, seed: 6015, context: UNSELECTED });
  runProperty("P-6.10-count-crosscheck-zero", zeroRun, crossCheck, { classOf, numRuns: 300, seed: 6016, context: UNSELECTED });
  assert.ok(seen.logs > 500, JSON.stringify(seen));
  assert.deepEqual(Object.keys(seen.filterFlags).sort(), Object.keys(FILTERS).sort(), `every reporter that takes a filter has rows whose command carries it: ${JSON.stringify(seen)}`);
  for (const n of [seen.scripts.backed, seen.scripts.missing, seen.pipes.kept, seen.pipes.masked]) assert.ok(n > 10, JSON.stringify(seen));
  // the spelled-out cases a command-to-model mismatch would get wrong: a plain `go test ./...` runs every test, `-run <re>` only the matching ones
  const goRun = (patterns, ...tests) => ({ ...run1([tf("a_test.go", tests)]), reporter: "go", verbose: true, patterns });
  assert.equal(wrappedCmd(goRun([], ["keep a", "pass"], ["drop b", "pass"])), "go test -v ./...");
  assert.deepEqual([modelOf(goRun([], ["keep a", "pass"], ["drop b", "pass"])).qualifying, commandCount(goRun([], ["keep a", "pass"], ["drop b", "pass"]))], [2, 2], "no -run: every test runs");
  assert.equal(wrappedCmd(goRun(["keep"], ["keep a", "pass"])), "go test -v -run \"keep\" ./...");
  assert.deepEqual([modelOf(goRun(["keep"], ["keep a", "pass"], ["drop b", "pass"])).qualifying, commandCount(goRun(["keep"], ["keep a", "pass"], ["drop b", "pass"]))], [1, 1], "-run keep: one test");
  assert.deepEqual([modelOf(goRun(["^keep"], ["keep a", "pass"])).qualifying, commandCount(goRun(["^keep"], ["keep a", "pass"]))], [0, 0], "go matches the name Test_keep_a, which `^keep` does not match");
  const pyFiltered = { ...run1([tf("a.py", [["drop a", "pass"]])]), reporter: "pytest", patterns: ["^keep"] };
  assert.equal(wrappedCmd(pyFiltered), "pytest a.py", "a runner without a flag in its command carries no filter");
  assert.deepEqual([modelOf(pyFiltered).qualifying, commandCount(pyFiltered), logCount(pyFiltered)], [1, 1, 1], "so every test runs");
  // controls: the cross-check disagrees with a model that does not read the command. A command with its filter dropped runs more tests;
  // a script wrapper without its script runs none; a log with its tests dropped shows fewer.
  const filteredRuns = sample.filter((run) => innerRuns(run) && patternsOf(run).length && run.shape === "log");
  assert.ok(filteredRuns.some((run) => commandCount(run, emittedCommand(run).replace(/\s*(?:--test-name-pattern=|-run |-t |--grep )"[^"]*"/g, "")) !== modelOf(run).qualifying), "a command without its filter counts differently");
  assert.ok(sample.some((run) => innerRuns(run) && modelOf(run).qualifying > 0 && commandCount(run, emittedCommand(run, wrappedCmd(run), {})) !== modelOf(run).qualifying || (wrapOf(run).kind === "script" && run.scripted && emittedCommand(run, wrappedCmd(run), {}) === null)), "a script wrapper whose script is removed runs nothing");
  const stripped = sample.find((run) => modelOf(run).qualifying > 0 && logCount(run) !== null);
  assert.notEqual(logCount(stripped, ""), modelOf(stripped).qualifying, "an empty log shows no test");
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
  runProperty("P-6.10-control-rows", anyRun, (run) => {
    for (const strict of [false, true]) {
      const row = { ...run, strict };
      assert.equal(controlProblem(judge, row), null);
      rows++;
    }
    return true;
  }, { classOf, numRuns: 400, seed: 6014, context: UNSELECTED });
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
// the cases ordinary mode accepts (all-skipped unittest, all-pending rspec, cached go): known issue KI-2, shipped on purpose (see
// .claude/specs/s01-property-reliability.known-issues.md). Expected to fail until a separate spec fixes it; it prints its counterexample.
property("P-6.2", "P1-ordinary-skipped (known issue)", knownIssueRun, P1_KNOWN_ISSUE(), { seed: 0x5eed12, numRuns: 200, todo: "KI-2" });
property("P-6.9", "P1-node-kinds", nodeZeroRun, P1_NODE_KINDS(), { seed: 0x5eed19, numRuns: 400 });

// What the plain command would be judged as: the same kind, mode, output and exit. A wrapper that ran its inner command is compared with
// that command (as resolved) unwrapped; a script wrapper whose script is missing ran no command, so no command printed what it printed:
// it has no plain row, and is only held to the refusal below. A pipe without pipefail reports the last program's exit, not the command's: it is judged like every other row, except
// when it hides the failure of a test that ran: that row must be refused.
const plainRowOf = (run) => (innerRuns(run) ? { ...caseOf(run, resolutionOf(run).inner), exit: innerExitOf(run), support: {} } : null);
const P2 = (judgeFn = judge) => (run) => {
  const model = modelOf(run);
  // the control: the same row with an executed test is accepted, wrapped, so a refusal below is not a row invalid for another reason
  const control = controlProblem(judgeFn, run);
  assert.equal(control, null, control ?? "");
  const wrapped = judgeFn(caseOf(run)), plain = plainRowOf(run), unwrapped = plain === null ? null : judgeFn(plain);
  // a pipe that hides the failure of a test that ran is refused: no credit and no early return. Every other wrapped row has the plain
  // row's verdict.
  if (model.maskedFailure) assert.equal(wrapped.accepted, false, `a pipe without pipefail hid the failure of an executed test (exit ${exitOf(run)}) and was credited: ${wrapped.reason}\n${describeCase(run)}`);
  else if (unwrapped !== null) assert.equal(wrapped.accepted, unwrapped.accepted, `${describeCase(run)}\nwithout the wrap: ${unwrapped.accepted} (${unwrapped.reason}); with it: ${wrapped.accepted} (${wrapped.reason})`);
  // and a wrapper that ran no test, or a pipe that hides the exit of a run that executed none, is never credited with one
  if (!model.ran) assert.equal(model.qualifying, 0);
  if (run.strict ? model.eligible : model.eligibleOrdinary) assert.equal(wrapped.accepted, false, `${model.zeroCase} credited through ${wrapOf(run).name}${exitKept(run) ? "" : " (exit masked)"} (${wrapped.reason})\n${describeCase(run)}`);
  return true;
};
// The masked-failure cases are known issue KI-5 (operator-approved, .claude/specs/s01-property-reliability.known-issues.md): bin/check-delta.mjs
// credits a row whose exit a pipe masked, because acceptance_valid reads no exit for a run that executed tests, and bin/ stays unchanged.
// The todo property below still asserts the refusal and prints its seed, path and counterexample; the property above covers every other case.
const PIPE_WRAPS = WRAPS.map((w, i) => (w.kind === "pipe" ? i : -1)).filter((i) => i >= 0);
const maskedFailureRun = anyRun.chain((run) => fc.constantFrom(...PIPE_WRAPS).map((wrap) => ({ ...run, wrap, pipefail: false, shape: "log" }))).filter((run) => modelOf(run).maskedFailure);
// The untagged-wrapper cases are known issue KI-37 (operator-approved, same known-issues file): bin/check-delta.mjs credits an UNTAGGED check
// (no check_kind) whose command wraps the runner in `sh -c`, `bash -c`, `zsh -c`, `make test` or a script file although the plain inner command
// is refused; the tagged kinds and the inline wrappers (env, timeout, cd, npm test) behave correctly, and bin/ stays unchanged. The class
// holds EXACTLY the runs where the wrapped verdict credits what the plain command refuses, no more: where checkResult still reads the
// report once wrapped (a Node TAP report, a pytest or Cargo run whose count it can read) both verdicts agree and the run stays in main P2.
// It is a predicate over the generated run, decided by the model alone (modelOf, wrapOf, run.kind, the runner the command resolves to, the
// executed counts), never by what checkResult returns. The table below was measured, not derived: for every runner the generator draws,
// every KI-37 wrapper and every way a run can be refused, checkResult was called read-only on the plain and the wrapped row of the same
// run; a situation is listed for a runner when the plain row is refused and the wrapped row is accepted, and for no other.
//   no-summary    the runner died before its summary: no count to read (a Node report too, but only behind make or a script)
//   all-failed    every executed test failed: pytest, jest, vitest and mocha count passes, so the plain row has no count; Cargo, go,
//                 unittest, rspec and Node count failures too, so it is accepted and so is the wrap
//   all-skipped / all-pending / cached   executed none: go, unittest and rspec plain rows are accepted in the ordinary mode (KI-2) and
//                 refused in require_ran mode; go -v counts only the pass and fail lines; the others refuse in both
//   zero-bare     no test file at all, zero-listed: files that hold no test; filtered: the name filters dropped every test. A runner
//                 that prints a "no tests" notice is refused wrapped as well (jest and vitest for no file, go for a file without
//                 tests, pytest, mocha, rspec, unittest and Node for all of them): they are not listed.
const KI37_WRAPS = Object.freeze(["sh -c", "bash -c", "zsh -c", "make test", "script"]);
const KI37_WRAP_INDEXES = WRAPS.map((w, i) => (KI37_WRAPS.includes(w.name) ? i : -1)).filter((i) => i >= 0);
// the executed tests of the run that passed (the filters of the emitted command applied, cached and dropped files left out)
const passedOf = (run) => viewOf(effOf(run)).files.filter((f) => f.kind === "tests" && !f.cached).reduce((n, f) => n + countOf(f.tests, "pass"), 0);
// the tests the runner reports as passed or failed, cached packages included (what `go test -v` prints a result line for)
const reportedOf = (run) => viewOf(effOf(run)).files.filter((f) => f.kind === "tests").reduce((n, f) => n + countOf(f.tests, "pass") + countOf(f.tests, "fail"), 0);
const KI37_SITUATIONS = Object.freeze({
  pytest: ["no-summary", "all-skipped", "all-failed"],
  jest: ["no-summary", "all-skipped", "all-failed", "zero-listed", "filtered"],
  vitest: ["no-summary", "all-skipped", "all-failed", "zero-listed", "filtered"],
  mocha: ["no-summary", "all-failed"],
  cargo: ["no-summary", "all-skipped", "zero-bare", "zero-listed"],
  go: ["no-summary", "all-skipped", "cached", "zero-bare", "filtered"],
  rspec: ["no-summary", "all-pending"],
  unittest: ["no-summary", "all-skipped"],
  "node-tap": ["no-summary"],
  "node-spec": ["no-summary"],
});
// which of those situations the run is in, from the model
const situationOf = (run) => {
  const model = modelOf(run);
  if (model.zeroCase === "missing-summary") return "no-summary";
  if (model.qualifying === 0) return model.zeroCase === "zero" ? (run.files.length === 0 ? "zero-bare" : "zero-listed") : model.zeroCase;
  return passedOf(run) === 0 ? "all-failed" : "ran";
};
// the runners whose plain row is accepted when every test was skipped, pending or cached (KI-2) unless the mode is require_ran: go
// (-v: also when it prints no pass or fail line), unittest and rspec
const skipsAcceptedPlain = (run, runner) => !run.strict && (["unittest", "rspec"].includes(runner) || (runner === "go" && !(run.verbose && reportedOf(run) === 0)));
// whether the wrapper hides the command from the reading that refuses the plain one: make and a script file always; sh, bash and zsh -c
// for pytest and rspec always, for jest and mocha when the emitted command carries no name filter, for no other runner
const hidesCommand = (run, runner) => wrapOf(run).kind === "script" || ["pytest", "rspec"].includes(runner) || (["jest", "mocha"].includes(runner) && patternsOf(run).length === 0);
const untaggedWrapperRefused = (run) => {
  if (run.kind !== "untagged" || !KI37_WRAPS.includes(wrapOf(run).name) || !innerRuns(run)) return false;
  const runner = resolutionOf(run).runner, situation = situationOf(run);
  if (!(KI37_SITUATIONS[runner] ?? []).includes(situation)) return false;
  if (["all-skipped", "all-pending", "cached"].includes(situation) && skipsAcceptedPlain(run, runner)) return false;
  return hidesCommand(run, runner);
};
const untaggedWrapperRun = anyRun.chain((run) => fc.constantFrom(...KI37_WRAP_INDEXES).map((wrap) => ({ ...run, kind: "untagged", wrap, scripted: true }))).filter(untaggedWrapperRefused);
const notMaskedRun = anyRun.filter((run) => !modelOf(run).maskedFailure && !untaggedWrapperRefused(run));
property("P-6.3", "P2", notMaskedRun, P2(), { seed: 0x5eed02, numRuns: 400 });
property("P-6.3", "P2-masked-pipe (known issue KI-5)", maskedFailureRun, P2(), { seed: 0x5eed13, numRuns: 200, todo: "KI-5" });
property("P-6.3", "P2-untagged-wrapper (known issue KI-37)", untaggedWrapperRun, P2(), { seed: 0x5eed37, numRuns: 200, todo: "KI-37" });

// P2's controls: a receipt that credits a pipe because it hides the exit (it takes a pipe without pipefail for a run that passed) fails P2,
// and so does one that treats a wrapper unlike the plain command
t("P-6.3 P2 fails on a receipt that credits a masked pipe or treats a wrapper unlike the plain command", (ctx, end) => {
  const masked = (row) => /\|\s*(?:cat|tee\b)/.test(row.cmd) && !row.cmd.startsWith("set -o pipefail");
  const creditsMaskedPipe = (row) => (masked(row) ? { accepted: true, reason: "exit 0" } : judge(row));
  const result = runProperty("P2-masked-pipe-control", anyRun, P2(creditsMaskedPipe), { classOf, numRuns: 400, expectFailure: true });
  assert.ok(masked({ cmd: wrappedCmd(result.counterexample) }), `the counterexample is a masked pipe: ${wrappedCmd(result.counterexample)}`);
  assert.match(String(result.error?.message), /credited through|without the wrap/);
  const wrapperDiffers = (row) => (/^npm (?:run )?test$|^make test$/.test(row.cmd) ? { accepted: !judge(row).accepted, reason: "inverted" } : judge(row));
  runProperty("P2-wrapper-control", anyRun, P2(wrapperDiffers), { classOf, numRuns: 400, expectFailure: true });
  // the refusal P2 asserts for a masked failure can be met: a receipt that refuses a pipe whose exit is masked holds on those cases
  const refusesMasked = (row) => (masked(row) ? { accepted: false, reason: "masked exit" } : judge(row));
  const held = runProperty("P2-masked-failure-refused", maskedFailureRun, P2(refusesMasked), { classOf, numRuns: 100, seed: 0x5eed14, context: UNSELECTED });
  assert.equal(held.failed, false);
  const credited = runProperty("P2-masked-failure-credited", maskedFailureRun, P2(creditsMaskedPipe), { classOf, numRuns: 100, expectFailure: true });
  assert.match(String(credited.error?.message), /hid the failure/);
  // the KI-37 partition: the todo holds exactly the runs where the wrapped verdict credits what the plain command refuses. The adjacent
  // cases below have the plain verdict wrapped and stay in main P2: they are run through it here (P2 passes on each)
  const wrapIndex = (name) => WRAPS.findIndex((w) => w.name === name);
  const untagged = (reporter, files, wrap) => ({ ...run1(files), reporter, kind: "untagged", wrap: wrapIndex(wrap), strict: false });
  const verdicts = (run) => [judge(caseOf(run)).accepted, judge(plainRowOf(run)).accepted];
  for (const wrap of KI37_WRAPS) {
    const stays = (name, run, expected) => {
      assert.equal(untaggedWrapperRefused(run), false, `${wrap}: ${name} stays in main P2`);
      assert.deepEqual(verdicts(run), expected, `${wrap}: ${name}: the wrapped and the plain verdict agree`);
      assert.equal(P2()(run), true, `${wrap}: ${name} passes P2`);
    };
    const failure = untagged("pytest", [tf("a.py", [["a", "pass"], ["b", "fail"]])], wrap);
    assert.equal(innerExitOf(failure), 1, `${wrap}: an executed failure exits non-zero`);
    stays("an executed failure beside a passing test", failure, [true, true]);
    const nodeZero = untagged("node-tap", [], wrap);
    assert.equal(modelOf(nodeZero).nodeReport, true);
    stays("a zero-test Node TAP report", nodeZero, [false, false]);
    stays("a zero-test pytest run", untagged("pytest", [tf("a.py", [])], wrap), [false, false]);
    const cargoFailed = untagged("cargo", [tf("a.rs", [["a", "fail"]])], wrap);
    assert.equal(innerExitOf(cargoFailed), 1, `${wrap}: a failing Cargo run exits non-zero`);
    assert.equal(passedOf(cargoFailed), 0, `${wrap}: no executed test passed`);
    stays("a Cargo run whose every executed test failed", cargoFailed, [true, true]);
    // and the runs that are KI-37's: the plain row is refused, and so is the wrapped row now that a wrapped check is classified before
    // its test evidence is credited (mocha behind make test, rspec behind sh -c, a pytest run whose executed tests all failed)
    const members = [["a pytest run whose executed tests all failed", untagged("pytest", [tf("a.py", [["a", "fail"]])], wrap)],
      ["a mocha run whose executed tests all failed (0 passing, 1 failing)", untagged("mocha", [tf("a.test.js", [["a", "fail"]])], wrap)],
      ["an rspec run that died before its summary", { ...untagged("rspec", [tf("a_spec.rb", [["a", "pass"]])], wrap), shape: "no-summary" }]];
    for (const [name, run] of members) {
      assert.equal(untaggedWrapperRefused(run), true, `${wrap}: ${name} is KI-37's`);
      assert.deepEqual(verdicts(run), [false, false], `${wrap}: ${name}: refused wrapped, refused plain`);
    }
    assert.equal(untaggedWrapperRefused({ ...members[0][1], kind: "behavioral_test" }), false, `${wrap}: a tagged kind is not`);
  }
  assert.equal(untaggedWrapperRefused({ ...untagged("pytest", [tf("a.py", [["a", "fail"]])], "sh -c"), wrap: wrapIndex("env") }), false, "an inline wrapper is not");
  end();
});

property("P-6.4", "P3", passingNodeRun, (run) => {
  const verdict = judge(caseOf(run));
  assert.equal(verdict.accepted, true, `${verdict.reason}\n${describeCase(run)}`);
  return true;
}, { seed: 0x5eed03, numRuns: 400 });

// The output a command prints, for a command and the files it points to: the log of the runner the resolver says it runs, built by that
// runner's own builder from the run's tests. A command that runs no test runner, or whose script is missing, prints no test output: it
// has none to give, and asking for it throws, so no case can pair such a command with a runner's report.
function outputOf(cmd, files, run) {
  const inner = resolveCommand(cmd, files), runner = inner === null ? null : runnerOf(inner);
  if (runner === null) throw new Error(`${JSON.stringify(cmd)} resolves to ${inner === null ? "no command (its script is missing)" : JSON.stringify(inner)}, which is no test runner and has no test output`);
  return REPORTERS[runner].build(viewOf({ ...run, reporter: runner }));
}
// `npm test` runs what scripts.test says: a Node run that names no file, in the reporter the run has
const npmNodeScript = (run) => ({ "package.json": JSON.stringify({ name: "pkg", scripts: { test: `node --test --test-reporter=${run.reporter === "node-tap" ? "tap" : "spec"}` } }) });
// a negative control for P3's generator: if no generated title ever reached the title rule, P3 would prove less than it says
property("P-6.4", "P3-control", passingNodeRun, (run) => {
  // every test passes and is titled like a file: from a command that names no file, each entry is then taken for a file
  const shaped = { ...run, kind: "behavioral_test", patterns: [], files: run.files.map((f) => ({ ...f, tests: f.tests.map((x) => ({ outcome: "pass", title: `${x.title.replace(/ /g, "")}.test.mjs` })) })) };
  if (modelOf(shaped).qualifying === 0) return true;
  // the control: the same row with titles that are not file-shaped is accepted, so the refusal below is the title rule's
  const plain = { ...shaped, files: shaped.files.map((f) => ({ ...f, tests: f.tests.map((x) => ({ ...x, title: x.title.replace(/\.test\.mjs$/, "") })) })) };
  // both logs are what the script's own command prints (outputOf resolves `npm test` to it), never a report chosen apart from it
  const files = npmNodeScript(run);
  const ok = judge({ cmd: "npm test", kind: plain.kind, log: outputOf("npm test", files, plain), exit: 0, strict: run.strict });
  assert.equal(ok.accepted, true, `the same row with plain titles was refused (${ok.reason})\n${outputOf("npm test", files, plain)}`);
  const verdict = judge({ cmd: "npm test", kind: shaped.kind, log: outputOf("npm test", files, shaped), exit: 0, strict: run.strict });
  assert.equal(verdict.accepted, false, `file-shaped titles were accepted\n${outputOf("npm test", files, shaped)}`);
  return true;
}, { seed: 0x5eed04, numRuns: 100 });

// P4: free text no runner adapter reads. The vocabulary has no summary word; the model checks that again before a case counts.
const SUMMARY_WORDS = /\b(?:pass(?:ed|ing)?|fail(?:ed|ing|ures?)?|tests?|ran|examples?|skipped|pending|collected|items|total|running|ok|found)\b/i;
const freeLine = fc.array(fc.oneof(word, fc.nat(999).map(String), fc.constantFrom("built", "done", "->", "[info]", "compiled", "warning:")), { minLength: 1, maxLength: 6 }).map((w) => w.join(" "));
// Each command comes with what it really runs and the output that program produces, both read from the command itself: `inner` is the
// command resolveCommand makes of it (a script wrapper: what its package.json, Makefile or script file runs), `runner` the test runner that
// is (runnerOf), and `control` the log that runner's own reporter builder prints for one executed test (Node's TAP for node, pytest's for
// pytest, and so on: one runner's output never stands in for another's). A command whose script runs no test runner (`node build.mjs`, a
// build step, `node --version`) has no control, because no test output is what it produces: the receipt must refuse it, and there is no
// executed test to accept. `expect` is the runner the case's author means the command to run; pairingProblem holds the two together.
// The control's exit status is the one that run really ends with, read from the same run the log is built from: 0 when its report shows
// only passes, non-zero when it shows a failure. Nothing pairs a passing report with an exit the runner would not give.
const controlRunOf = (runner) => twinOf({ ...run1([]), reporter: runner, verbose: true });
const controlLog = (runner) => logOf(controlRunOf(runner));
const controlExit = (runner) => exitOf(controlRunOf(runner));
const commandOf = (cmd, files, expect) => {
  const inner = resolveCommand(cmd, files), runner = inner === null ? null : runnerOf(inner);
  return { cmd, files, inner, runner, expect, ...(runner === null ? {} : { control: controlLog(runner), controlExit: controlExit(runner) }) };
};
// What is wrong with a command's pairing of command, runner and control, null when it holds. It re-reads the command, so a case built by
// hand (a control for another runner, a wrapper pointing at a script that runs no test runner) is found out.
const pairingProblem = (c) => {
  const inner = resolveCommand(c.cmd, c.files ?? {}), runner = inner === null ? null : runnerOf(inner);
  if (runner !== c.runner || runner !== c.expect) return `${JSON.stringify(c.cmd)} runs ${inner === null ? "no command (its script is missing)" : JSON.stringify(inner)}, a ${runner ?? "non-runner"}; the case says ${c.runner ?? "no runner"} (expected ${c.expect ?? "no runner"})`;
  if (runner === null) return c.control === undefined ? null : `${JSON.stringify(c.cmd)} runs no test runner, yet the case has a control log`;
  return c.control === controlLog(runner) ? null : `${JSON.stringify(c.cmd)} runs ${runner}, but its control is not ${runner}'s output`;
};
const controlOf = (reporter) => commandOf(baseCmd(twinOf({ ...run1([]), reporter, verbose: true })), {}, reporter);
const viaScript = (reporter, cmd, files) => { const inner = controlOf(reporter).cmd; return commandOf(cmd, files(inner), reporter); };
const P4_COMMANDS = [
  ...REPORTER_NAMES.map(controlOf),
  viaScript("pytest", "npm test", (inner) => ({ "package.json": JSON.stringify({ scripts: { test: inner } }) })),
  viaScript("cargo", "make check", (inner) => ({ Makefile: `check:\n\t${inner}\n` })),
  viaScript("node-tap", "./run.sh", (inner) => ({ "run.sh": `#!/bin/sh\n${inner}\n` })),
  commandOf("make check", { Makefile: "check:\n\t./run.sh\n", "run.sh": "#!/bin/sh\nbuild-it\n" }, null),
  commandOf("./run.sh", { "run.sh": "#!/bin/sh\nbuild-it\n" }, null),
  commandOf("npm test", { "package.json": JSON.stringify({ scripts: { test: "node build.mjs" } }) }, null),
  commandOf("npm test", { "package.json": JSON.stringify({ scripts: { test: "node --version" } }) }, null),
  commandOf("npm run build && npm test", { "package.json": JSON.stringify({ scripts: { build: "tsc", test: "node build.mjs" } }) }, null),
];
const freeLogOf = (c) => `${c.lines.join("\n")}\n`;
// the vocabulary has no summary word; a draw that happens to hold one is not a case of this property, so it is never generated
const freeLog = fc.record({
  lines: fc.array(freeLine, { maxLength: 8 }), kind: fc.constantFrom(...TEST_KINDS), exit: fc.constantFrom(0, 1), strict: fc.boolean(),
  command: fc.constantFrom(...P4_COMMANDS),
})
  // a command with a control is judged on rows whose exit is the control's own (what its runner's passing report ends with); a command
  // with no test runner has no report to agree with, so it keeps both exits
  .map((c) => (c.command.runner === null ? c : { ...c, exit: c.command.controlExit }))
  .filter((c) => !SUMMARY_WORDS.test(freeLogOf(c)));
const P4 = (judgeFn = judge) => (c) => {
  const log = freeLogOf(c);
  const { cmd, runner } = c.command;
  // every row, generated or written by hand, is checked first: a control that pairs a report with an exit its run would not end with
  // (a passing report with a non-zero exit, a failing report with exit 0) is refused before either row reaches the judge
  assert.equal(controlExitProblem(c), null, controlExitProblem(c) ?? "");
  // the command, the runner and the control it is judged with are one pairing: a control that is not what the command's own script prints is no control
  assert.equal(pairingProblem(c.command), null, pairingProblem(c.command) ?? "");
  // the control and the mutant are the same row but for the log: command, kind, mode and exit status are byte-equal, asserted here
  const mutant = { cmd, kind: c.kind, log, exit: c.exit, strict: c.strict };
  if (runner !== null) {
    const controlRow = { ...mutant, log: c.command.control };
    const { log: _controlLog, ...controlRest } = controlRow, { log: _mutantLog, ...mutantRest } = mutant;
    assert.equal(JSON.stringify(controlRest), JSON.stringify(mutantRest), "the control and the mutant differ in more than the log");
    assert.notEqual(controlRow.log, mutant.log);
    const summary = judgeFn(controlRow);
    assert.equal(summary.accepted, true, `the same row with ${runner}'s own summary was refused (${summary.reason}): cmd ${JSON.stringify(cmd)}, kind ${c.kind}, require_ran ${c.strict}\n${c.command.control}`);
  }
  const verdict = judgeFn(mutant);
  assert.equal(verdict.accepted, false, `cmd ${JSON.stringify(cmd)}, files ${JSON.stringify(c.command.files)}, kind ${c.kind}\n${log}`);
  return true;
};
// A generated case whose control pairs a report with an exit the runner would not give is no case: the control's report is a passing one,
// so its exit is the one a passing run ends with, read from the very run that built the report. (P4 itself only holds the exit fixed
// between control and mutant; the generator and this check are what make that exit the real one.)
const controlExitProblem = (c) => {
  const { runner } = c.command;
  if (runner === null) return null;
  const run = controlRunOf(runner);
  if (failedOf(run) !== 0) return `${runner}'s control report shows a failure`;
  return c.exit === exitOf(run) ? null : `the control row pairs ${runner}'s passing report with exit ${c.exit}`;
};
const P4Generated = P4;
property("P-6.5", "P4", freeLog, P4Generated(), { seed: 0x5eed05, numRuns: 300, classOf: (c) => `${c.kind}/${c.strict}/${c.command.cmd}` });

t("P-6.5 P4's controls are each runner's own output, a script with no test runner has none, and a receipt that accepts free text fails P4", (ctx, end) => {
  // every control log is what its runner's builder prints, and none is another runner's
  const markers = { "node-tap": /^TAP version 13$/m, "node-spec": /^[✔✖] .*\(\d/m, pytest: /^collected 1 items$/m, jest: /^Tests:/m, vitest: /^\s+Tests\s/m, go: /^--- PASS/m, cargo: /^test \S+ \.\.\. ok$/m, unittest: /^Ran 1 test/m, rspec: /1 example/, mocha: /1 passing/ };
  for (const c of P4_COMMANDS.filter((x) => x.runner !== null)) {
    assert.match(c.control, markers[c.runner], `${c.cmd}: the control is not ${c.runner}'s output`);
    if (!c.runner.startsWith("node")) assert.doesNotMatch(c.control, /^TAP version|^[✔✖] /m, `${c.cmd}: a Node report stands in for ${c.runner}`);
  }
  assert.deepEqual(new Set(P4_COMMANDS.filter((x) => x.runner !== null).map((x) => x.runner)), new Set(REPORTER_NAMES), "every runner has a command");
  assert.equal(new Set(REPORTER_NAMES.map((r) => controlOf(r).control)).size, REPORTER_NAMES.length, "each runner prints its own output");
  // every command's pairing holds when its command is read again: the runner and the control are the ones its own script gives
  for (const c of P4_COMMANDS) assert.equal(pairingProblem(c), null, c.cmd);
  assert.deepEqual(P4_COMMANDS.filter((x) => x.runner !== null && Object.keys(x.files).length > 0).map((x) => [x.cmd, x.inner === controlOf(x.runner).cmd]),
    [["npm test", true], ["make check", true], ["./run.sh", true]], "a wrapped command runs the very command whose output it is given");
  // a wrapper paired with a reporter its script cannot produce fails the pairing check, and so does P4 on it
  const forged = [
    { ...commandOf("npm test", { "package.json": JSON.stringify({ scripts: { test: "node --version" } }) }, "pytest"), runner: "pytest", control: controlLog("pytest") }, // pytest output for `node --version`
    { ...commandOf("npm test", { "package.json": JSON.stringify({ scripts: { test: controlOf("jest").cmd } }) }, "jest"), control: controlLog("pytest") }, // jest script, pytest output
    { ...commandOf("make check", { Makefile: "check:\n\tnode build.mjs\n" }, "cargo"), runner: "cargo", control: controlLog("cargo") },
    { ...commandOf("./run.sh", { "run.sh": `#!/bin/sh\n${controlOf("go").cmd}\n` }, "node-tap"), runner: "node-tap", control: controlLog("node-tap") }, // go script, node output
    { ...commandOf("npm run test", { "package.json": JSON.stringify({ scripts: { lint: "eslint ." } }) }, "mocha"), runner: "mocha", control: controlLog("mocha") }, // no test script at all
    { ...commandOf("sh -c 'node --version'", {}, "rspec"), runner: "rspec", control: controlLog("rspec") }, // an inline relay of a non-runner
    { ...commandOf("env CI=1 echo built", {}, "unittest"), runner: "unittest", control: controlLog("unittest") },
    { ...commandOf("npm test", { "package.json": JSON.stringify({ scripts: { test: "node build.mjs" } }) }, null), control: controlLog("pytest") }, // a control on a command that has none
  ];
  // a control row that pairs a passing report with a failing exit is no control: P4 refuses to judge it
  assert.throws(() => P4Generated()({ command: controlOf("node-tap"), kind: "behavioral_test", strict: false, lines: ["built"], exit: 1 }), /passing report with exit 1/, "node-tap control with exit 1");
  assert.deepEqual([...new Set(P4_COMMANDS.filter((x) => x.runner !== null).map((x) => x.controlExit))], [0], "every control's report is a passing one and exits 0");
  for (const c of forged) {
    assert.notEqual(pairingProblem(c), null, `${c.cmd}: ${JSON.stringify(c.files)} paired with ${c.runner} was accepted`);
    assert.throws(() => P4()({ command: c, kind: "behavioral_test", strict: false, lines: ["built"], exit: 0 }), /runs|control/, c.cmd);
  }
  // a command whose script runs no test runner has no control; its output is not a runner's
  const none = P4_COMMANDS.filter((x) => x.runner === null);
  assert.ok(none.length >= 3 && none.every((x) => x.control === undefined), "no control for a script that runs no test runner");
  assert.ok(none.some((x) => x.cmd === "npm test" && /node build\.mjs/.test(x.files["package.json"])), "the `node build.mjs` script is a case the receipt must not credit");
  // control: a receipt that accepts a log with no summary fails P4, on a row the model says executed nothing
  const lenient = (row) => (SUMMARY_WORDS.test(row.log) ? judge(row) : { accepted: true, reason: "no summary needed" });
  const result = runProperty("P4-lenient-control", freeLog, P4Generated(lenient), { classOf: (c) => `${c.kind}/${c.strict}/${c.command.cmd}`, numRuns: 100, expectFailure: true });
  assert.ok(!SUMMARY_WORDS.test(freeLogOf(result.counterexample)));
  // control: a receipt that credits npm test for a script that runs no test runner fails P4 on that row
  const crediting = (row) => (row.cmd === "npm test" && !SUMMARY_WORDS.test(row.log) ? { accepted: true, reason: "npm test credited" } : judge(row));
  runProperty("P4-script-control", freeLog, P4Generated(crediting), { classOf: (c) => `${c.kind}/${c.strict}/${c.command.cmd}`, numRuns: 200, expectFailure: true });
  end();
});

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
// a directory under the temp dir: a private copy made by this process (makeTrackerCopy), a marked directory made by hand, or an unmarked one
const copyDir = (ctx, { marker = true, made = marker } = {}) => {
  const dir = made ? makeTrackerCopy("zero-test-copy-")
    : fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zero-test-copy-")));
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (marker && !made) fs.writeFileSync(path.join(dir, COPY_MARKER), "");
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
  // a marked directory under the temp dir that this process did not make as a copy is refused: the marker alone proves nothing
  throwsNaming({ RT_TRACKER_ROOT: copyDir(ctx, { marker: true, made: false }), RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT");
  throwsNaming({ RT_TRACKER_ROOT: path.join(copy, "missing"), RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT");
  throwsNaming({ RT_TRACKER_ROOT: os.tmpdir(), RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT"); // the temp dir itself is not a copy
  // another git checkout, as a developer shell would leave in the environment: refused even with the marker outside the temp dir
  const checkout = copyDir(ctx, { marker: false });
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: checkout, env: childEnv() }).status, 0);
  throwsNaming({ RT_TRACKER_ROOT: checkout, RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT");
  // the same checkout with the marker written into it, under the temp dir: still not a copy this process made
  fs.writeFileSync(path.join(checkout, COPY_MARKER), "");
  throwsNaming({ RT_TRACKER_ROOT: checkout, RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT");
  // a copy made by this process, then replaced by a marked directory of the same name, is refused only if its real path was not recorded
  // (a copy that is removed is refused too: it is no longer a directory)
  const gone = copyDir(ctx);
  fs.rmSync(gone, { recursive: true, force: true });
  throwsNaming({ RT_TRACKER_ROOT: gone, RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT");
  // a symlink to a made copy resolves to its real path and is accepted; a symlink to a hand-marked directory is not
  const linkTo = (target) => { const l = path.join(os.tmpdir(), `zero-test-link-${process.pid}-${Math.random().toString(36).slice(2)}`); fs.symlinkSync(target, l); ctx.after(() => fs.rmSync(l, { force: true })); return l; };
  assert.equal(readPbtEnv({ RT_TRACKER_ROOT: linkTo(copy), RT_ALLOW_TRACKER_ROOT: "1" }).trackerRoot, copy);
  throwsNaming({ RT_TRACKER_ROOT: linkTo(checkout), RT_ALLOW_TRACKER_ROOT: "1" }, "RT_TRACKER_ROOT");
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
  // a copy another process made is refused (the marker is on disk, but this process did not make the directory); a copy the process
  // makes itself is honoured, and the runner follows it
  const pbtUrl = JSON.stringify(new URL("./helpers/pbt.mjs", import.meta.url).href);
  const foreign = copyDir(ctx);
  const refused = spawnSync(process.execPath, ["--input-type=module", "-e", `import ${pbtUrl};`],
    { cwd: HERE, env: childEnv({ RT_TRACKER_ROOT: foreign, RT_ALLOW_TRACKER_ROOT: "1" }), encoding: "utf8" });
  assert.notEqual(refused.status, 0, "a marked copy made by another process was honoured");
  assert.ok(refused.stderr.includes("RT_TRACKER_ROOT"), refused.stderr);
  const own = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { makeTrackerCopy, readPbtEnv } from ${pbtUrl};
    import fs from "node:fs";
    const copy = makeTrackerCopy();
    try { console.log(readPbtEnv({ RT_TRACKER_ROOT: copy, RT_ALLOW_TRACKER_ROOT: "1" }).trackerRoot === copy); } finally { fs.rmSync(copy, { recursive: true, force: true }); }`],
    { cwd: HERE, env: childEnv(), encoding: "utf8" });
  assert.equal(own.status, 0, own.stderr);
  assert.equal(own.stdout.trim(), "true");
  end();
});

// R-6: the registration is bound to the directory, not to its path. A directory that replaced a private copy at the same path is refused,
// marked (empty marker or the copied token) or not, and so is a symlink to the copy.
t("P-6.7 a directory that replaced a private copy at its registered path is refused, whatever it holds", (ctx, end) => {
  const env = (dir) => ({ RT_TRACKER_ROOT: dir, RT_ALLOW_TRACKER_ROOT: "1" });
  for (const how of ["unmarked", "empty marker", "copied token"]) {
    const copy = makeTrackerCopy("zero-test-replaced-"), moved = `${copy}-moved`;
    ctx.after(() => { fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(moved, { recursive: true, force: true }); });
    assert.equal(readPbtEnv(env(copy)).trackerRoot, copy, `${how}: the copy itself is honoured`);
    const token = fs.readFileSync(path.join(copy, COPY_MARKER), "utf8");
    assert.ok(token.length >= 32, "the marker holds a random token");
    fs.renameSync(copy, moved);
    fs.mkdirSync(copy);
    if (how !== "unmarked") fs.writeFileSync(path.join(copy, COPY_MARKER), how === "copied token" ? token : "");
    assert.throws(() => readPbtEnv(env(copy)), /RT_TRACKER_ROOT/, how);
  }
  // the same directory with another token in its marker is not the copy that was made either
  const copy = makeTrackerCopy("zero-test-retoken-");
  ctx.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  fs.writeFileSync(path.join(copy, COPY_MARKER), "not the token");
  assert.throws(() => readPbtEnv(env(copy)), /RT_TRACKER_ROOT/);
  assert.notEqual(makeTrackerCopy("zero-test-two-"), copy);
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
  const spawners = ["zero-test-property.test.mjs", "s01-out.test.mjs", "golden-fixtures.test.mjs", "pbt-manual-evidence-coverage.test.mjs", "pbt-selected-replay.test.mjs", "helpers/s01-out.mjs", "helpers/node-report.mjs"];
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
  // no test starts a shell the host picks: the shell a child runs is MODEL_SHELL by name, never sh (dash in the deployment container, bash
  // in POSIX mode on macOS), never `shell: true`, never execSync (which runs /bin/sh)
  const shellNames = ["s", "h"].join(""), shellCall = new RegExp(`\\b(?:${["exec", "Sync"].join("")}|${["spawn", "Sync"].join("")}|${["exec", "FileSync"].join("")}|${["spa", "wn"].join("")})\\(\\s*([^,)]*)`, "g");
  const hostShell = new RegExp(`^["'\`](?:/bin/|/usr/bin/)?(?:${shellNames}|dash|ash)["'\`]$`);
  const shellOpt = new RegExp(`\\bshell\\s*:\\s*(?!false\\b)`);
  let shellCalls = 0;
  for (const file of spawners) {
    const code = codeOf(fs.readFileSync(path.join(HERE, file), "utf8"));
    for (const m of code.matchAll(shellCall)) {
      if (code[m.index - 1] === ".") continue;
      shellCalls++;
      const first = m[1].trim();
      assert.ok(!hostShell.test(first) && !m[0].startsWith(["exec", "Sync"].join("")), `${file}: a child process started through the host's sh: ${m[0]}`);
      let depth = 0, i = m.index + m[0].indexOf("(");
      for (; i < code.length; i++) { if (code[i] === "(") depth++; else if (code[i] === ")" && --depth === 0) break; }
      assert.ok(!shellOpt.test(code.slice(m.index, i + 1)), `${file}: a child process option shell: ${code.slice(m.index, m.index + 80)}`);
    }
    // a shell this file asks for by name is bash, and only through MODEL_SHELL
    assert.ok(!new RegExp(`(?:spawn|spawnSync|execFileSync)\\(\\s*["'](?:${shellNames}|dash|zsh)["']`).test(code), `${file}: a shell other than MODEL_SHELL`);
  }
  assert.ok(shellCalls >= 8, `${shellCalls} spawn calls checked for the host shell`);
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
  // a control and a calibration run on the pinned configuration, whatever the environment selects: none of them is a property under test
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
  // (an explicitly unselected context: it never inherits RT_PBT_PROPERTY, RT_PBT_PATH or RT_PBT_NO_SHRINK, and prints no PBT-REPLAY line)
  const failing = (() => { try { runProperty("count-marked", SUM, sumBelow(150), { numRuns: 100, seed: 42, context: UNSELECTED }); } catch (e) { return e; } return null; })();
  assert.equal(failing?.pbtFailed, true);
  assert.equal(runProperty("count-unselected", SUM, sumBelow(1e9), { numRuns: 9, seed: 42, context: UNSELECTED }).evaluated, 9, "a calibration runs its own run count, not RT_PBT_RUNS");
  assert.throws(() => runProperty("count-context", SUM, sumBelow(1e9), { context: { unselected: true } }), /unknown context/, "only the exported UNSELECTED context is one");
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

// ---- Independent expectations. These lists are written by hand from the plan's pins (P-6.1 to P-6.11) and are never computed from what this
// file registers: a registration that is removed, renamed or added must be removed, renamed or added here too, or the guard fails.
// The property tests (registered with property(); each is a todo when it names a known issue):
const EXPECTED_PROPERTIES = Object.freeze([
  "P-6.1 P1",
  "P-6.2 P1-ordinary",
  "P-6.2 P1-ordinary-skipped (known issue)",
  "P-6.9 P1-node-kinds",
  "P-6.3 P2",
  "P-6.3 P2-masked-pipe (known issue KI-5)",
  "P-6.3 P2-untagged-wrapper (known issue KI-37)",
  "P-6.4 P3",
  "P-6.4 P3-control",
  "P-6.5 P4",
]);
// The other tests (registered with t()):
const EXPECTED_TESTS = Object.freeze([
  "P-6.4 calibration: the Node log builders match what the installed node prints, and get the same verdict",
  "P-6.4 calibration: the wrapper resolver names the command a real shell runs, and a missing script prints what the model says",
  "P-6.10 modelOf is a pure function of the generated run, and counts what executed",
  "P-6.10 the count modelOf gives is the count the emitted command and the reporter's own log show, for every kind of row",
  "P-6.10 every row is built valid: the control row (the same row with an executed test) is accepted for every reporter, kind and wrapping",
  "P-6.10 a parser stub that reports a positive count and accepts every row makes P1 fail, and one that refuses every row fails the control",
  "P-6.3 P2 fails on a receipt that credits a masked pipe or treats a wrapper unlike the plain command",
  "P-6.5 P4's controls are each runner's own output, a script with no test runner has none, and a receipt that accepts free text fails P4",
  "P-6.6 this file uses nothing from the checker's module but checkResult, and calls no fast-check runner",
  "P-6.7 a bad RT_PBT_RUNS, RT_PBT_SEED, RT_PBT_PATH or RT_TRACKER_ROOT throws, naming the variable",
  "P-6.7 the suite itself throws on a bad value, in a fresh process",
  "P-6.7 a directory that replaced a private copy at its registered path is refused, whatever it holds",
  "P-6.7 every child runner helper removes RT_TRACKER_ROOT, RT_ALLOW_TRACKER_ROOT, RT_TD, RT_IMPL_SEQ_DIR and NODE_TEST_CONTEXT from the child's environment",
  "P-6.8 a passing full run evaluates exactly its run count, a failing run reports a counterexample, a saved-path replay evaluates one case",
  "P-6.8 with RT_PBT_PROPERTY set only that property is registered, and the first class of a failure is kept",
  "P-6.8 the guard credits a body only when it reached its last statement, so an early return fails it",
  "P-6.11 every property in this file runs through runProperty, and no fast-check runner is called outside pbt.mjs",
  "P-6.11 a todo property must name an approved known issue: exactly KI-2, KI-5 and KI-37, and KI-99 (or a bare todo) fails the run",
]);
// The tests above that call runProperty themselves (controls and calibrations), and the receipt names each must leave.
const EXPECTED_RUNNER_USERS = Object.freeze({
  // the generated-case tests registered through t(): each draws its cases through runProperty
  "P-6.10 modelOf is a pure function of the generated run, and counts what executed": ["P-6.10-model-pure"],
  "P-6.10 the count modelOf gives is the count the emitted command and the reporter's own log show, for every kind of row": ["P-6.10-count-crosscheck", "P-6.10-count-crosscheck-zero"],
  "P-6.10 every row is built valid: the control row (the same row with an executed test) is accepted for every reporter, kind and wrapping": ["P-6.10-control-rows"],
  "P-6.10 a parser stub that reports a positive count and accepts every row makes P1 fail, and one that refuses every row fails the control": [
    "P1-stub-control", "P1-ordinary-stub-control", "P1-node-kinds-stub-control", "P1-known-issue-stub-control",
    "P1-refuser-control", "P1-ordinary-refuser-control", "P1-node-kinds-refuser-control",
  ],
  "P-6.3 P2 fails on a receipt that credits a masked pipe or treats a wrapper unlike the plain command": ["P2-masked-pipe-control", "P2-wrapper-control", "P2-masked-failure-refused", "P2-masked-failure-credited"],
  "P-6.5 P4's controls are each runner's own output, a script with no test runner has none, and a receipt that accepts free text fails P4": ["P4-lenient-control", "P4-script-control"],
  "P-6.8 with RT_PBT_PROPERTY set only that property is registered, and the first class of a failure is kept": ["count-control", "count-marked", "count-unselected"],
});
const propertyName = (title) => title.replace(/^P-6\.\d+ /, "");
// a run is narrowed to some tests (--test-name-pattern) when node passes the pattern on to this file's process
const NARROWED = process.execArgv.some((a) => a === "--test-name-pattern" || a.startsWith("--test-name-pattern="));

// What the declared tests must be, compared with exact equality against the hand-written lists. A full run declares every expected test
// and property; a replay (`replay` is RT_PBT_PROPERTY) declares every expected test and exactly the one property it names, and a selector
// that names no expected property is itself a problem. Problems are short sentences; none means the inventory is exactly right.
function inventoryProblems(declared, { replay, properties = EXPECTED_PROPERTIES, tests = EXPECTED_TESTS } = {}) {
  const problems = [];
  let target = properties;
  if (replay !== undefined) {
    target = properties.filter((title) => propertyName(title) === replay);
    if (target.length !== 1) problems.push(`RT_PBT_PROPERTY=${JSON.stringify(replay)} matches no property of this file`);
  }
  const want = [...tests, ...target];
  for (const title of want) if (!declared.includes(title)) problems.push(`not registered: ${title}`);
  for (const title of new Set(declared)) if (!want.includes(title)) problems.push(`registered but not expected: ${title}`);
  for (const title of new Set(declared)) if (declared.filter((x) => x === title).length > 1) problems.push(`registered ${declared.filter((x) => x === title).length} times: ${title}`);
  return problems;
}

// The runProperty receipts every wanted name must have: [{name, kind?}] against RECEIPTS-like records. A receipt counts only when
// runProperty wrote it (RECEIPTS is filled by helpers/pbt.mjs and nowhere else), it evaluated at least one case and, when a kind is
// asked for, has that kind. Entering a test body, or ending its callback, leaves no receipt.
function receiptProblems(wanted, receipts) {
  return wanted.filter(({ name, kind }) => !receipts.some((r) => r.name === name && r.evaluated >= 1 && (kind === undefined || r.kind === kind)))
    .map(({ name, kind }) => `no runProperty receipt for ${name}${kind ? ` (kind ${kind})` : ""}`);
}

// Every generated-case test registered through t() must be a registered test and have receipt names to answer for.
const unlistedGeneratedTests = (generated, users, tests) => generated.filter((title) => !tests.includes(title) || !(users[title]?.length > 0))
  .map((title) => `not tied to a runProperty receipt: ${title}`);

// Every JS source under the test directory except vendored node_modules: [relative path, absolute path].
function testSources(dir, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const r = rel ? `${rel}/${e.name}` : e.name, full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...testSources(full, r));
    else if (/\.(?:mjs|cjs|js|mts|cts|ts)$/.test(e.name)) out.push([r, full]);
  }
  return out;
}
// a direct use of fast-check's runners or property builders, or an import of the library, in the code (not the comments) of `src`
function directRunnerProblems(src) {
  const code = codeOf(src);
  const problems = [];
  if (new RegExp(`\\b${F}\\s*\\.\\s*(?:${["assert", "check", "(?:async)?[Pp]roperty", "asyncAssert"].join("|")})\\b|\\b${F}\\s*\\[|\\}\\s*=\\s*${F}\\b`).test(code)) problems.push("runs or builds a property without runProperty");
  if (new RegExp(`(?:from|import\\s*\\(|require\\s*\\()\\s*["'\`]${escapeRe(FC)}["'\`]`).test(code)) problems.push("imports the property library directly instead of through pbt.mjs");
  return problems;
}
// every test file and helper under `dir` (not vendored code) except the runner's own module `except`: "file: problem"
const directRunnerFindings = (dir, except) => testSources(dir).filter(([rel]) => rel !== except)
  .flatMap(([rel, full]) => directRunnerProblems(fs.readFileSync(full, "utf8")).map((p) => `${rel}: ${p}`));

// ---- P-6.11 every property in this file went through runProperty
t("P-6.11 every property in this file runs through runProperty, and no fast-check runner is called outside pbt.mjs", async (ctx, end) => {
  // 1. receipts: runProperty itself records each run; a property counts only with its own receipt, whatever its body did
  assert.deepEqual([...startedProperties].filter((name) => !ranProperties.has(name)), [], "a property whose body ran but never went through runProperty");
  const wantedProperties = (NARROWED ? EXPECTED_PROPERTIES.filter((title) => startedProperties.has(propertyName(title))) : EXPECTED_PROPERTIES.filter((title) => selected(propertyName(title))))
    .map((title) => ({ name: propertyName(title), kind: "property" }));
  const wantedUsers = Object.entries(EXPECTED_RUNNER_USERS).filter(([title]) => !NARROWED || guard.finished.has(title)).flatMap(([, names]) => names.map((name) => ({ name })));
  assert.deepEqual(receiptProblems([...wantedProperties, ...wantedUsers], RECEIPTS), [], "a declared property or control that left no receipt from runProperty");
  // every generated-case test registered through t() (the hand-written list below) is one of the runner users above, so it needs a receipt too
  const GENERATED_T_TESTS = [
    "P-6.10 modelOf is a pure function of the generated run, and counts what executed",
    "P-6.10 the count modelOf gives is the count the emitted command and the reporter's own log show, for every kind of row",
    "P-6.10 every row is built valid: the control row (the same row with an executed test) is accepted for every reporter, kind and wrapping",
  ];
  assert.deepEqual(unlistedGeneratedTests(GENERATED_T_TESTS, EXPECTED_RUNNER_USERS, EXPECTED_TESTS), [], "a generated-case t() test that is not tied to a runProperty receipt");
  assert.deepEqual(unlistedGeneratedTests(GENERATED_T_TESTS, { [GENERATED_T_TESTS[0]]: ["x"] }, EXPECTED_TESTS), GENERATED_T_TESTS.slice(1).map((title) => `not tied to a runProperty receipt: ${title}`), "a generated-case test dropped from the runner users is found");
  // the registrations in the source are the expected ones (the count of the hand-written list, not of what this run registered)
  const src = fs.readFileSync(SELF, "utf8");
  assert.equal([...codeOf(src).matchAll(/^property\(\s*"P-6\.\d+"/gm)].length, EXPECTED_PROPERTIES.length, "property call sites in this file");
  // 2. no direct runner in this file, in any other test file or in any helper (vendored node_modules aside), and pbt.mjs holds the one
  assert.deepEqual(independenceProblems(src), []);
  assert.deepEqual(directRunnerFindings(HERE, "helpers/pbt.mjs"), []);
  const pbt = fs.readFileSync(path.join(HERE, "helpers", "pbt.mjs"), "utf8");
  const run = new RegExp(`\\b${F}\\.${["check"].join("")}\\(`);
  assert.ok(run.test(pbt), "pbt.mjs holds the one place that runs a property");
  assert.ok(!new RegExp(`\\b${F}\\.${["assert"].join("")}\\(`).test(codeOf(pbt)), "and it calls no assert-style runner either");

  // controls. A fixture property registered the way property() registers one, which evaluates its predicate itself instead of calling
  // runProperty, leaves no receipt and is refused; the same fixture through runProperty is accepted.
  const fixture = (name, bypass) => {
    const predicate = (n) => n >= 0;
    if (bypass) for (const value of fc.sample(fc.nat(), { seed: 7, numRuns: 10 })) assert.ok(predicate(value));
    else runProperty(name, fc.nat(), predicate, { numRuns: 10, context: UNSELECTED });
    return { name, kind: "calibration" };
  };
  assert.deepEqual(receiptProblems([fixture("fixture-routed", false)], RECEIPTS), [], "a fixture through runProperty is accepted");
  const bypassed = fixture("fixture-bypass", true);
  assert.deepEqual(receiptProblems([bypassed], RECEIPTS), ["no runProperty receipt for fixture-bypass (kind calibration)"], "a fixture that bypasses runProperty is refused");
  assert.deepEqual(RECEIPTS.filter((r) => r.name === "fixture-bypass"), []);
  // a t()-registered generated-case test whose cases come from fc.sample, never through runProperty, leaves no receipt: its title is refused
  // even though its body ran to its last statement; the same test through runProperty is accepted
  const tGuard = execGuard();
  const tBypass = tGuard.wrap("fixture-t-bypass", (_ctx, done) => { for (const v of fc.sample(fc.nat(), { seed: 8, numRuns: 5 })) assert.ok(v >= 0); done(); });
  const tRouted = tGuard.wrap("fixture-t-routed", (_ctx, done) => { runProperty("fixture-t-routed-receipt", fc.nat(), (v) => v >= 0, { numRuns: 5, context: UNSELECTED }); done(); });
  await tBypass({}); await tRouted({});
  assert.deepEqual(tGuard.problems(), [], "both fixture bodies ran to their last statement");
  const tUsers = { "fixture-t-bypass": ["fixture-t-bypass-receipt"], "fixture-t-routed": ["fixture-t-routed-receipt"] };
  assert.deepEqual(receiptProblems(Object.values(tUsers).flat().map((name) => ({ name })), RECEIPTS), ["no runProperty receipt for fixture-t-bypass-receipt"], "a t() property with no runProperty record fails");
  // a receipt of another kind, or one that evaluated nothing, or a forged record handed in, does not stand in for a property's receipt
  assert.equal(receiptProblems([{ name: "fixture-routed", kind: "property" }], RECEIPTS).length, 1, "a calibration receipt is not a property receipt");
  assert.equal(receiptProblems([{ name: "x", kind: "property" }], [{ name: "x", kind: "property", evaluated: 0 }]).length, 1, "a receipt that evaluated no case does not count");
  assert.deepEqual(receiptProblems([{ name: "x", kind: "property" }], [{ name: "x", kind: "property", evaluated: 3 }]), []);
  // the source scan refuses each direct use, in test files and in helpers, and ignores comments and vendored code
  const callOf = (fn) => `${F}.${fn}(arb, () => true);\n`;
  for (const bad of [callOf("assert"), callOf("check"), callOf("property"), callOf("asyncProperty"), callOf("asyncAssert"), `${F}["${"assert"}"](p);\n`, `const { ${"check"} } = ${F};\n`, `import ${F} from "${FC}";\n`]) {
    assert.notDeepEqual(directRunnerProblems(bad), [], bad);
  }
  for (const good of [`const v = ${F}.sample(${F}.nat(), 3);\n`, `// ${F}.${"assert"}(p)\n`, `const s = "${F} is a word";\n`]) assert.deepEqual(directRunnerProblems(good), [], good);
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "p611-tree-"));
  ctx.after(() => fs.rmSync(tree, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries({
    "helpers/pbt.mjs": callOf("check"), "helpers/other.mjs": callOf("property"), "some.test.mjs": callOf("assert"), "sub/dir/deep.test.mjs": callOf("check"),
    "ok.test.mjs": `const v = ${F}.sample(${F}.nat(), 3);\n`, "node_modules/vendored/index.js": callOf("assert"), "notes.txt": callOf("assert"),
  })) { fs.mkdirSync(path.dirname(path.join(tree, rel)), { recursive: true }); fs.writeFileSync(path.join(tree, rel), text); }
  assert.deepEqual(directRunnerFindings(tree, "helpers/pbt.mjs").map((x) => x.split(":")[0]).sort(), ["helpers/other.mjs", "some.test.mjs", "sub/dir/deep.test.mjs"], "every unvendored file but the runner's module is scanned");
  end();
});

// The known-issue list is closed: exactly KI-2, KI-5 and KI-37 may be a todo. A todo naming anything else fails the run.
t("P-6.11 a todo property must name an approved known issue: exactly KI-2, KI-5 and KI-37, and KI-99 (or a bare todo) fails the run", (ctx, end) => {
  assert.deepEqual([...KNOWN_ISSUES], ["KI-2", "KI-5", "KI-37"]);
  for (const ki of ["KI-2", "KI-5", "KI-37"]) assert.equal(todoProblem(ki), null, `${ki} is approved`);
  for (const ki of ["KI-99", "KI-1", "KI-3", "KI-4", "ki-2", "KI-22", "", "true", true, undefined, null]) assert.match(todoProblem(ki) ?? "", /not an approved known issue/, `${String(ki)} is refused`);
  // the registration itself throws before it declares anything, so a file with such a todo does not load: AC-6 fails
  const before = [declaredProperties.length, todoTitles.length];
  for (const todo of ["KI-99", true]) assert.throws(() => property("P-6.99", "P-unlisted-todo", fc.constant(0), () => true, { todo }), /not an approved known issue/);
  assert.deepEqual([declaredProperties.length, todoTitles.length], before, "a refused todo registers nothing");
  // in this file: every property todo names a listed issue, the set is exactly KI-2, KI-5 and KI-37, and no other todo form is used
  const code = codeOf(fs.readFileSync(SELF, "utf8"));
  const named = [...code.matchAll(/^property\(.*\btodo:\s*([^,}\s]+)/gm)].map((m) => m[1]);
  assert.deepEqual(named.sort(), ["\"KI-2\"", "\"KI-37\"", "\"KI-5\""], "the property call sites that are todo");
  assert.deepEqual([...code.matchAll(/^\s*(?:test|it|t)\.todo\(|\btodo:\s*true\b/gm)].length, 0, "no other todo form");
  assert.ok(/^property\("P-6\.3", "P2-masked-pipe \(known issue KI-5\)"/m.test(code) && /^property\("P-6\.3", "P2-untagged-wrapper \(known issue KI-37\)"/m.test(code) && /^property\("P-6\.2", "P1-ordinary-skipped \(known issue\)"/m.test(code));
  if (!process.env.RT_PBT_PROPERTY) assert.deepEqual(todoTitles.slice().sort(), ["P-6.2 P1-ordinary-skipped (known issue)", "P-6.3 P2-masked-pipe (known issue KI-5)", "P-6.3 P2-untagged-wrapper (known issue KI-37)"]);
  end();
});

// R-exec: every declared test reached its last statement. A known-issue todo is excused when it ran and failed with a counterexample or held.
// The inventory of declared tests is the hand-written one above, compared by exact equality (a full run, or a replay of one property).
test("guard: executed-count", () => {
  const replay = readPbtEnv(process.env).property;
  assert.deepEqual(inventoryProblems(guard.declared.map((d) => d.name), { replay }), [], "the declared tests are not the expected ones");
  assert.deepEqual(guardProblems(guard, knownIssueOutcome, todoTitles), [], "declared tests that did not run to their last assertion");
  for (const title of todoTitles) assert.ok(ranProperties.has(propertyName(title)), `${title}: the known-issue property did not run`);
  // every expected property ran through runProperty and every control left its receipt (the P-6.11 rule, whatever the run was narrowed to)
  const target = EXPECTED_PROPERTIES.filter((title) => replay === undefined || propertyName(title) === replay).map((title) => ({ name: propertyName(title), kind: "property" }));
  assert.deepEqual(receiptProblems([...target, ...Object.values(EXPECTED_RUNNER_USERS).flat().map((name) => ({ name }))], RECEIPTS), []);
  // controls: an omitted registration, an unexpected one, a duplicate and a replay selector that matches no property are each refused
  const full = [...EXPECTED_TESTS, ...EXPECTED_PROPERTIES];
  assert.deepEqual(inventoryProblems(full), [], "the exact inventory of a full run is accepted");
  assert.deepEqual(inventoryProblems(full.filter((title) => title !== EXPECTED_PROPERTIES[0])), [`not registered: ${EXPECTED_PROPERTIES[0]}`], "an omitted property registration");
  assert.deepEqual(inventoryProblems(full.filter((title) => title !== EXPECTED_TESTS[5])), [`not registered: ${EXPECTED_TESTS[5]}`], "an omitted t() registration");
  assert.deepEqual(inventoryProblems([...full, "P-6.99 extra"]), ["registered but not expected: P-6.99 extra"], "an added registration");
  assert.equal(inventoryProblems([...full, EXPECTED_TESTS[0]]).length, 1, "a registration made twice");
  assert.equal(inventoryProblems(full, { replay: "P1" }).length, EXPECTED_PROPERTIES.length - 1, "a replay of P1 that registered every property");
  const one = [...EXPECTED_TESTS, "P-6.1 P1"];
  assert.deepEqual(inventoryProblems(one, { replay: "P1" }), [], "a replay registers every test and exactly the selected property");
  assert.equal(inventoryProblems(EXPECTED_TESTS, { replay: "P1" }).length, 1, "a replay that registered nothing for its selector");
  assert.match(inventoryProblems(EXPECTED_TESTS, { replay: "no-such-property" }).join("\n"), /matches no property/, "a replay selector that matches no property");
  assert.match(inventoryProblems(one, { replay: "P" }).join("\n"), /matches no property/, "a selector is the whole property name, not a prefix");
  assert.ok(inventoryProblems(EXPECTED_TESTS.slice(1), { replay: "P1" }).length >= 2);
  // what a run of this file tells its reader (P-10.8 reads it): the checkout it tested and the seeds its properties ran with
  const seeds = Object.fromEntries(RECEIPTS.filter((r) => r.kind === "property").map((r) => [r.name, r.seed]));
  console.log(`PBT-RUN ${JSON.stringify({ root: trackerRoot(), seeds })}`);
});
