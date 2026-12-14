#!/usr/bin/env node
// Pin and regression runner for the monotonic-gate-convergence plan. Every test file is run on its own
// (`node --test --test-reporter=tap <one file>`, a few at a time), never several files in one call.
//
//   node test/monotonic-pins.mjs P-<n> <test files...>
//       each file must run >= 1 credited test named `P-<n>.<k> ...`, and every pin id of P-<n> must be credited
//   node test/monotonic-pins.mjs --verify-files <test files...>
//       each file must run >= 1 credited test and fail none
//   node test/monotonic-pins.mjs --verify-family repro|reach|build-loop|routing|core
//       the same for the family's passing baseline inventory (b42a4280) plus any newer test/<family>-*.test.mjs
//
// A credited test is a passing leaf test with type `test`, not skipped, TODO or expected to fail, that Node reports
// from inside the test file's own process and whose definition resolves to the named file (or, for a directory,
// to a file inside it). Node 26 also reports a file that ran no test (no match for the name pattern, a module with
// no tests) as a top-level `ok` point named after the file; that point carries no `entryFile` and never credits.
// Exits 1 on a missing file, a failing file, a file with no credited test,
// or an uncredited pin id; 2 on bad usage.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));

export const PINS = {
  "P-1": ["P-1.1", "P-1.2"],
  "P-2": ["P-2.1", "P-2.2"],
  "P-3": ["P-3.1", "P-3.2", "P-3.3"],
  "P-4": ["P-4.1", "P-4.2"],
  "P-5": ["P-5.1", "P-5.2", "P-5.3"],
  "P-6": ["P-6.1"],
  "P-7": ["P-7.1", "P-7.2", "P-7.3"],
  "P-8": ["P-8.1", "P-8.2", "P-8.3"],
  "P-9": ["P-9.1", "P-9.2"],
};

export const KNOWN_RED = ["build-loop-e2e.test.mjs", "build-loop-next-hint.test.mjs"];

export const BASELINE = {
  repro: [
    "repro-container-credit.test.mjs", "repro-container-e2e.test.mjs", "repro-container-untracked.test.mjs",
    "repro-container-validate.test.mjs", "repro-disposition.test.mjs", "repro-evidence-file-failure.test.mjs",
    "repro-evidence.test.mjs", "repro-guidance.test.mjs", "repro-handover.test.mjs", "repro-merge-go-cache.test.mjs",
    "repro-merge-go-unknown-count.test.mjs", "repro-merge-landing-entry.test.mjs", "repro-merge-manifest.test.mjs",
    "repro-merge-node.test.mjs", "repro-merge-strict.test.mjs", "repro-node-default-wrapper-count.test.mjs",
    "repro-node-shared-isolation.test.mjs", "repro-node22-entry-file.test.mjs", "repro-open-risks.test.mjs",
    "repro-retire-finished.test.mjs", "repro-spec-cleanup-entry.test.mjs", "repro-spec-counter-output.test.mjs",
    "repro-spec-leading-space.test.mjs", "repro-spec-line-one-title.test.mjs", "repro-spec-multiline-title.test.mjs",
    "repro-spec-tap-like-stdout.test.mjs", "repro-spec-wrapper-output.test.mjs", "repro-store.test.mjs",
    "repro-tap-cleanup-status.test.mjs", "repro-wrapped-dot-exit-code.test.mjs",
  ],
  reach: [
    "reach-adoption-paths.test.mjs", "reach-disagreement.test.mjs", "reach-f034-replay.test.mjs",
    "reach-field.test.mjs", "reach-gate-task-acs.test.mjs", "reach-skill-text.test.mjs",
    "reach-static-receipt.test.mjs", "reach-static-refusal.test.mjs",
  ],
  "build-loop": [
    "build-loop-accept.test.mjs", "build-loop-realism.test.mjs", "build-loop-vendored-commit.test.mjs",
    "build-loop-vendored-linebreak.test.mjs", "build-loop-vendored-prestaged.test.mjs",
    "build-loop-vendored-removed-prefix.test.mjs",
  ],
  routing: [
    "routing-ac01.test.mjs", "routing-ac02.test.mjs", "routing-ac03.test.mjs", "routing-ac04.test.mjs",
    "routing-ac05.test.mjs", "routing-ac06.test.mjs", "routing-ac07.test.mjs", "routing-ac09.test.mjs",
    "routing-ac10.test.mjs", "routing-ac11.test.mjs", "routing-ac12-brief-regression.test.mjs",
    "routing-ac12.test.mjs", "routing-ac13.test.mjs", "routing-ac14.test.mjs", "routing-ac15.test.mjs",
    "routing-ac16.test.mjs", "routing-ac17-pin-credit-repro.test.mjs", "routing-ac17.test.mjs",
    "routing-ac18.test.mjs", "routing-ac19.test.mjs", "routing-ac20.test.mjs", "routing-attestation-stamps.test.mjs",
    "routing-calibration-request-state.test.mjs", "routing-cli-drain.test.mjs",
    "routing-cli-tracker-format.test.mjs", "routing-counterfactual-pipe-drain.test.mjs", "routing-derive.test.mjs",
    "routing-empty-impl-summary.test.mjs", "routing-export-pipe-drain.test.mjs", "routing-pin-runner.test.mjs",
    "routing-policy-creation.test.mjs", "routing-policy-version.test.mjs", "routing-pr77-fixes.test.mjs",
    "routing-recovered-attestation-tier-floor.test.mjs", "routing-replay-ambiguous-reason.test.mjs",
    "routing-replay-null-answer.test.mjs", "routing-replay-reason-tamper.test.mjs",
    "routing-replay-reasons.test.mjs", "routing-replay-request-failure-tamper.test.mjs",
    "routing-repro-ac14-duplicate-executor.test.mjs", "routing-repro-build-fixed-attester-lock.test.mjs",
    "routing-repro-c2-exit-with-clean-summary.test.mjs", "routing-repro-confidence.test.mjs",
    "routing-repro-decide-invalid-menu-effort.test.mjs", "routing-repro-emergency-throw.test.mjs",
    "routing-repro-error-fallback.test.mjs", "routing-repro-executor-attestation-diffstat.test.mjs",
    "routing-repro-fallback-rules-pick.test.mjs", "routing-repro-falsy-read-error.test.mjs",
    "routing-repro-fixed-defect-reattest.test.mjs", "routing-repro-fixed-reason-priority.test.mjs",
    "routing-repro-fixed-reason-with-unreadable-fact.test.mjs", "routing-repro-fixtures-in-ordinary-shard.test.mjs",
    "routing-repro-full-gate-scope.test.mjs", "routing-repro-malformed-http-probabilities.test.mjs",
    "routing-repro-malformed-live-answer.test.mjs", "routing-repro-menu-model-reread.test.mjs",
    "routing-repro-missing-fixed-effort.test.mjs", "routing-repro-missing-http-score-probabilities.test.mjs",
    "routing-repro-missing-http-score-type.test.mjs", "routing-repro-mistyped-protected-fact.test.mjs",
    "routing-repro-null-fake-score.test.mjs", "routing-repro-null-menu.test.mjs",
    "routing-repro-null-protected-path.test.mjs", "routing-repro-null-score-probabilities.test.mjs",
    "routing-repro-null-vendor.test.mjs", "routing-repro-ordinary-node22.test.mjs", "routing-repro-payload.test.mjs",
    "routing-repro-pin-run-no-partial-credit.test.mjs", "routing-repro-plan-review-gate-fields.test.mjs",
    "routing-repro-plan-review-gate-getters.test.mjs", "routing-repro-policy-precision.test.mjs",
    "routing-repro-previous-fixed-executor.test.mjs", "routing-repro-readme-fallback.test.mjs",
    "routing-repro-readme-payload.test.mjs", "routing-repro-resume-saved-vendors.test.mjs",
    "routing-repro-retry.test.mjs", "routing-repro-review-retry-kill-switch.test.mjs",
    "routing-repro-review-stakes-fence.test.mjs", "routing-repro-revoked-facts.test.mjs",
    "routing-repro-run-executor-menu.test.mjs", "routing-repro-unlisted-state-getter.test.mjs",
    "routing-repro-unreadable-fixed-model.test.mjs", "routing-requestless-fallback-summary.test.mjs",
  ],
  core: ["adaptive-empty-wave.test.mjs", "discretionary-budget.test.mjs", "release.test.mjs"],
};

const EVENT_MARK = "\u0000monotonic-pins-event ";
const RUNNER_FILE = fileURLToPath(import.meta.url);

/** Test-runner reporter: writes one marked JSON line per finished test, with the location Node recorded for it. */
export default async function* eventReporter(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const d = event.data;
    yield `${EVENT_MARK}${JSON.stringify({
      passed: event.type === "test:pass", name: d.name, testId: d.testId, parentId: d.parentId,
      file: d.file ?? null, entryFile: d.entryFile ?? null, type: d.details?.type ?? null,
      skip: d.skip !== undefined && d.skip !== false, todo: d.todo !== undefined && d.todo !== false,
      expectFailure: d.expectFailure !== undefined && d.expectFailure !== false,
    })}\n`;
  }
}

const canonical = (p) => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p));

function belongsTo(target, file) {
  if (!file) return false;
  const real = canonical(file);
  if (!fs.statSync(target).isDirectory()) return real === canonical(target);
  const rel = path.relative(canonical(target), real);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Reporter events of one run -> { credited: [leaf names], failed: [names] }. A pass credits only when it is a
 * leaf test reported from inside a test file's own process (Node's synthetic file-level point has no `entryFile`)
 * and both the file that defines it and the file that ran it resolve to the target file, or lie inside the
 * target directory.
 */
export function parseEvents(events, target) {
  const parents = new Set(events.filter((e) => e.parentId).map((e) => `${e.entryFile}:${e.parentId}`));
  const credited = [];
  const failed = [];
  for (const e of events) {
    const notRun = e.skip || e.todo || e.expectFailure;
    if (!e.passed && !notRun) failed.push(e.name);
    if (!e.passed || notRun || e.type !== "test" || !e.entryFile) continue;
    if (parents.has(`${e.entryFile}:${e.testId}`)) continue;
    if (!belongsTo(target, e.file) || !belongsTo(target, e.entryFile)) continue;
    credited.push(e.name);
  }
  return { credited, failed };
}

function splitStderr(stderr) {
  const events = [];
  const rest = [];
  for (const line of stderr.split("\n")) {
    if (line.startsWith(EVENT_MARK)) events.push(JSON.parse(line.slice(EVENT_MARK.length)));
    else rest.push(line);
  }
  return { events, stderr: rest.join("\n") };
}

function runFile(file, pattern) {
  const env = { ...process.env, SPEC_ROUTING: process.env.SPEC_ROUTING ?? "off" };
  delete env.NODE_TEST_CONTEXT;
  const args = [
    "--test", "--test-reporter=tap", "--test-reporter-destination=stdout",
    `--test-reporter=${RUNNER_FILE}`, "--test-reporter-destination=stderr",
    ...(pattern ? [`--test-name-pattern=${pattern}`] : []), file,
  ];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (status) => resolve({ file, status, tap: out, ...splitStderr(err) }));
  });
}

async function runAll(files, pattern, concurrency = 4) {
  const results = new Array(files.length);
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const i = next++;
      results[i] = await runFile(files[i], pattern);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  return results;
}

export function familyFiles(family) {
  const onDisk = fs.readdirSync(TEST_DIR).filter((f) => f.startsWith(`${family}-`) && f.endsWith(".test.mjs"));
  const names = [...new Set([...BASELINE[family], ...onDisk])].filter((f) => !KNOWN_RED.includes(f));
  return names.sort().map((f) => path.join(TEST_DIR, f));
}

function fail(msg) {
  process.stderr.write(`monotonic-pins: ${msg}\n`);
}

async function main(argv) {
  const [mode, ...rest] = argv;
  let files;
  let group = null;
  if (mode === "--verify-family") {
    if (rest.length !== 1 || !Object.hasOwn(BASELINE, rest[0])) return usage();
    files = familyFiles(rest[0]);
  } else if (mode === "--verify-files") {
    files = rest;
  } else if (Object.hasOwn(PINS, mode ?? "")) {
    group = mode;
    files = rest;
  } else return usage();
  if (files.length === 0) return usage();

  const missing = files.filter((f) => !fs.existsSync(f));
  if (missing.length) {
    for (const f of missing) fail(`missing file: ${f}`);
    return 1;
  }

  const idOf = (name) => (group ? new RegExp(`^${group.replace(/[-.]/g, "\\$&")}\\.\\d+(?=$|\\D)`).exec(name)?.[0] ?? null : null);
  const runs = await runAll(files, group ? `^${group}\\.` : null);
  const covered = new Set();
  let bad = false;
  let passed = 0;
  let failedCount = 0;
  for (const run of runs) {
    const { credited, failed } = parseEvents(run.events, run.file);
    const matching = group ? credited.filter((n) => idOf(n) !== null) : credited;
    for (const n of matching) covered.add(idOf(n));
    passed += matching.length;
    failedCount += failed.length + (run.status !== 0 && failed.length === 0 ? 1 : 0);
    const problems = [];
    if (run.status !== 0) problems.push(`exit ${run.status}`);
    if (failed.length) problems.push(`not ok: ${failed.join("; ")}`);
    if (matching.length === 0) problems.push(group ? `no passing ${group}.<n> test` : "no passing test");
    if (problems.length) {
      bad = true;
      fail(`${run.file}: ${problems.join(", ")}`);
      if (run.stderr.trim()) process.stderr.write(run.stderr);
      if (failed.length || run.status !== 0) process.stderr.write(run.tap);
    } else process.stdout.write(`ok ${run.file} (${matching.length} tests)\n`);
  }
  if (group) {
    const uncovered = PINS[group].filter((id) => !covered.has(id));
    if (uncovered.length) {
      bad = true;
      fail(`no passing test for ${uncovered.join(", ")}`);
    }
  }
  if (bad && failedCount === 0) failedCount = 1;
  process.stdout.write(`# tests ${passed + failedCount}\n# pass ${passed}\n# fail ${failedCount}\n`);
  return bad ? 1 : 0;
}

function usage() {
  process.stderr.write(`usage: node monotonic-pins.mjs <${Object.keys(PINS).join("|")}> <test files...>\n` +
    `       node monotonic-pins.mjs --verify-files <test files...>\n` +
    `       node monotonic-pins.mjs --verify-family <${Object.keys(BASELINE).join("|")}>\n`);
  return 2;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
