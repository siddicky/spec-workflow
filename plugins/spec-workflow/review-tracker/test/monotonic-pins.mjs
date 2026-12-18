#!/usr/bin/env node
// Pin and regression runner for the monotonic-gate-convergence plan. Every test file is run on its own
// (`node --test --test-reporter=tap <one file>`, a few at a time), never several files in one call.
//
//   node test/monotonic-pins.mjs P-<n> <test files...>
//       each file must run >= 1 credited test named `P-<n>.<k> ...`, and every pin id of P-<n> must be credited
//   node test/monotonic-pins.mjs --verify-files <test files...>
//       each file must run >= 1 credited test and fail none
//   node test/monotonic-pins.mjs --verify-family repro|reach|build-loop|routing|core
//       the same for the family's passing baseline inventory (b42a4280) plus any newer test/<family>-*.test.mjs;
//       a baseline file that runs its tests in a nested test process (so its own run reports only the file point)
//       is run again in the runner's own process (`--test-isolation=none`, `--experimental-test-isolation=none`
//       before Node 23.6) and credited from that run's leaf
//       events by the same rule; its stdout never credits, and neither does a suite or wrapper whose children all skip
//
// A credited test is a passing leaf test with type `test`, not skipped, TODO or expected to fail, whose reported
// location is a call in the named file (or, for a directory, a file inside it) that registers the test with a body
// written in that same file, as read from the file's source with acorn. The location is what Node reports on every
// supported version and isolation mode; `entryFile` is not (Node 22 never sets it, `--test-isolation=none` neither).
// Node 26 reports a file that ran no test (no match for the name pattern, a module with no tests) as a top-level
// `ok` point at 1:1 named after the file; no call registers a test there, so it never credits.
// Exits 1 on a missing file, a failing file, a file with no credited test,
// or an uncredited pin id; 2 on bad usage.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as acorn from "../server/node_modules/acorn/dist/acorn.mjs";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));

export const PINS = {
  "P-1": ["P-1.1", "P-1.2", "P-1.3", "P-1.4"],
  "P-2": ["P-2.1", "P-2.2", "P-2.3", "P-2.4"],
  "P-3": ["P-3.1", "P-3.2"],
  "P-4": ["P-4.1", "P-4.2", "P-4.3", "P-4.4", "P-4.5", "P-4.6"],
  "P-5": ["P-5.1"],
  "P-6": ["P-6.1", "P-6.2", "P-6.3", "P-6.4", "P-6.5", "P-6.6"],
  "P-7": ["P-7.1", "P-7.2", "P-7.3", "P-7.4", "P-7.5", "P-7.6"],
  "P-8": ["P-8.1", "P-8.2"],
  "P-9": ["P-9.1", "P-9.2", "P-9.3"],
  "P-10": ["P-10.1", "P-10.2", "P-10.3", "P-10.4", "P-10.5"],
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
      passed: event.type === "test:pass", name: d.name, nesting: d.nesting,
      file: d.file ?? null, line: d.line ?? null, column: d.column ?? null, type: d.details?.type ?? null,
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

const FUNCTION_NODES = new Set(["FunctionExpression", "ArrowFunctionExpression"]);

function parseSource(file) {
  const text = fs.readFileSync(file, "utf8");
  const options = { ecmaVersion: "latest", locations: true, allowHashBang: true };
  try {
    return acorn.parse(text, { ...options, sourceType: "module" });
  } catch {
    return acorn.parse(text, { ...options, sourceType: "script" });
  }
}

const FUNCTION_SCOPES = new Set(["Program", "FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const BLOCK_SCOPES = new Set(["BlockStatement", "ForStatement", "ForInStatement", "ForOfStatement", "SwitchStatement", "CatchClause", "StaticBlock"]);
const IMPORT_NODES = new Set(["ImportSpecifier", "ImportDefaultSpecifier", "ImportNamespaceSpecifier"]);

function bindingNames(pattern, out = []) {
  if (!pattern) return out;
  if (pattern.type === "Identifier") out.push(pattern.name);
  else if (pattern.type === "ObjectPattern") for (const p of pattern.properties) bindingNames(p.type === "RestElement" ? p.argument : p.value, out);
  else if (pattern.type === "ArrayPattern") for (const p of pattern.elements) bindingNames(p, out);
  else if (pattern.type === "AssignmentPattern") bindingNames(pattern.left, out);
  else if (pattern.type === "RestElement") bindingNames(pattern.argument, out);
  return out;
}

const declare = (scope, name, isLocalFunction) => scope.names.set(name, !scope.names.has(name) && isLocalFunction);

function lookup(scope, name) {
  for (let s = scope; s; s = s.parent) if (s.names.has(name)) return s;
  return null;
}

/**
 * Source file -> Set of "line:column" call sites (as Node reports a test's location: 1-based, at the callee, or at the
 * property name of a member call) whose last argument is a function written in that file: a function literal, or a
 * name that resolves, by the file's lexical scopes, to a binding declared only as a function literal and never
 * reassigned. An imported, bound, computed, member-accessed or parameter-supplied body is not.
 */
export function localBodyCallSites(file) {
  const calls = [];
  const assignments = [];
  const walk = (node, scope, fnScope) => {
    if (!node || typeof node.type !== "string") return;
    let inner = scope;
    let innerFn = fnScope;
    if (FUNCTION_SCOPES.has(node.type)) {
      if (node.type === "FunctionDeclaration" && node.id) declare(scope, node.id.name, true);
      inner = innerFn = { parent: node.type === "Program" ? null : scope, names: new Map() };
      if (node.type === "FunctionExpression" && node.id) declare(inner, node.id.name, true);
      for (const param of node.params ?? []) for (const name of bindingNames(param)) declare(inner, name, false);
    } else if (BLOCK_SCOPES.has(node.type)) {
      inner = { parent: scope, names: new Map() };
      if (node.type === "CatchClause") for (const name of bindingNames(node.param)) declare(inner, name, false);
    }
    if (node.type === "VariableDeclaration") {
      const target = node.kind === "var" ? fnScope : scope;
      for (const d of node.declarations) {
        if (d.id.type === "Identifier") declare(target, d.id.name, FUNCTION_NODES.has(d.init?.type));
        else for (const name of bindingNames(d.id)) declare(target, name, false);
      }
    } else if (node.type === "ClassDeclaration" && node.id) declare(scope, node.id.name, false);
    else if (IMPORT_NODES.has(node.type)) declare(scope, node.local.name, false);
    else if (node.type === "AssignmentExpression" || node.type === "UpdateExpression") {
      for (const name of bindingNames(node.left ?? node.argument)) assignments.push({ name, scope });
    } else if (node.type === "CallExpression") calls.push({ node, scope });
    for (const key of Object.keys(node)) {
      if (key === "loc") continue;
      const child = node[key];
      if (Array.isArray(child)) for (const c of child) walk(c, inner, innerFn);
      else if (child && typeof child === "object") walk(child, inner, innerFn);
    }
  };
  walk(parseSource(file), null, null);
  for (const { name, scope } of assignments) lookup(scope, name)?.names.set(name, false);
  const sites = new Set();
  for (const { node, scope } of calls) {
    const body = node.arguments.at(-1);
    if (!body) continue;
    const local = FUNCTION_NODES.has(body.type) || (body.type === "Identifier" && lookup(scope, body.name)?.names.get(body.name) === true);
    if (!local) continue;
    const at = node.callee.type === "MemberExpression" && !node.callee.computed ? node.callee.property : node.callee;
    sites.add(`${at.loc.start.line}:${at.loc.start.column + 1}`);
  }
  return sites;
}

function cachedSites(cache, file) {
  const key = canonical(file);
  if (!cache.has(key)) {
    try {
      cache.set(key, localBodyCallSites(key));
    } catch {
      cache.set(key, new Set());
    }
  }
  return cache.get(key);
}

/**
 * Reporter events of one run -> { credited: [leaf names], failed: [names] }. A pass credits only when it is a leaf
 * test (no test nested directly under it; Node reports children before their parent) whose reported location is in
 * the target file, or a file inside the target directory, and that file's own source registers a test there with a
 * body written in that file. Node's synthetic point for a file that ran no test sits at 1:1, where no such call is.
 */
export function parseEvents(events, target) {
  const sites = new Map();
  const credited = [];
  const failed = [];
  events.forEach((e, i) => {
    const notRun = e.skip || e.todo || e.expectFailure;
    if (!e.passed && !notRun) failed.push(e.name);
    if (!e.passed || notRun || e.type !== "test") return;
    if (i > 0 && events[i - 1].nesting === e.nesting + 1) return;
    if (!belongsTo(target, e.file) || !Number.isInteger(e.line) || !Number.isInteger(e.column)) return;
    if (!cachedSites(sites, e.file).has(`${e.line}:${e.column}`)) return;
    credited.push(e.name);
  });
  return { credited, failed };
}

const NESTED_RESULT = /^# ( *)(✔|✖) (.*?)(?: \([\d.]+m?s\))?( \\# (?:SKIP|TODO).*)?$/;

/**
 * TAP stdout of a file whose tests ran in a nested test process -> names of the nested passing leaf tests, or [] when
 * any nested line reports a failure. The nested runner's spec lines reach TAP as `# ✔ <title>` comments, children
 * indented under their parent and printed before it; skipped and TODO tests never count.
 */
export function nestedLeafPasses(tap) {
  const results = [];
  for (const line of tap.split("\n")) {
    const m = NESTED_RESULT.exec(line);
    if (!m) continue;
    if (m[2] === "✖") return [];
    results.push({ depth: m[1].length, name: m[3], counts: !m[4] });
  }
  return results
    .filter((r, i) => r.counts && !(i > 0 && results[i - 1].depth > r.depth))
    .map((r) => r.name);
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

/** Node version string -> the CLI flag that sets test isolation to `mode` (renamed from the experimental flag in 23.6). */
export function testIsolationFlag(mode, version = process.versions.node) {
  const [major, minor] = version.split(".").map(Number);
  const experimental = major < 23 || (major === 23 && minor < 6);
  return `--${experimental ? "experimental-" : ""}test-isolation=${mode}`;
}

function runFile(file, pattern, isolation = null) {
  const env = { ...process.env, SPEC_ROUTING: process.env.SPEC_ROUTING ?? "off" };
  delete env.NODE_TEST_CONTEXT;
  const args = [
    "--test", ...(isolation ? [testIsolationFlag(isolation)] : []), "--test-reporter=tap", "--test-reporter-destination=stdout",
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
  let baselineFiles = new Set();
  if (mode === "--verify-family") {
    if (rest.length !== 1 || !Object.hasOwn(BASELINE, rest[0])) return usage();
    files = familyFiles(rest[0]);
    baselineFiles = new Set(BASELINE[rest[0]].map((f) => path.join(TEST_DIR, f)));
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
  for (let run of runs) {
    const direct = parseEvents(run.events, run.file);
    const nestedBaseline = direct.credited.length === 0 && run.status === 0 && direct.failed.length === 0 && baselineFiles.has(run.file);
    if (nestedBaseline) run = await runFile(run.file, null, "none");
    const { credited, failed } = nestedBaseline ? parseEvents(run.events, run.file) : direct;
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
