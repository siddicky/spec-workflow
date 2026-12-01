#!/usr/bin/env node
// expect-tests <test file> <pin id>... — the pin wrapper every AC check of a plan runs its test file through.
//
// It runs `node --test --test-reporter=tap --test-name-pattern=^(<id> |<id> ...)` on the file (from the repo root, with the scrubbed
// child environment of helpers/node-report.mjs). The TAP report goes to stdout; a second reporter (expect-tests-reporter.mjs)
// writes the runner's own test:pass / test:fail events, one JSON line each, to a temp file. Pins are judged from those events, so
// every test's name is exactly the string Node registered (a trailing space, "\r", U+2028 and the like survive); TAP text is
// never parsed for a name. An entry belongs to a pin when its name starts with "<id> ". The run passes only when the child exits
// 0, no entry failed, every listed id has exactly one belonging entry of type 'test', that entry passed with no skip or todo, and
// no belonging entry (test or suite) failed or carries skip or todo. A suite named after a pin never counts by itself.
//
// It fails closed when it cannot trust what it read: the event file is missing, unparsable or cut short (no end marker), an
// event lacks a string name or a 'test'/'suite' type or carries a field the wrapper does not know (such as expectFailure),
// or the number of events (all, and failed) differs from the number of `ok`/`not ok` entries in the TAP report.
//
// In every outcome it first relays the child's TAP stdout unchanged, then prints one summary line:
//   expect-tests: <file>: <passed ids> passed[; missing or failing: <ids>]
// Exit: 0 every pin passed, 1 otherwise, 2 usage error (no file or no ids).
import cp from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { childEnv } from "./node-report.mjs";

// <repo>/plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const REPORTER = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "expect-tests-reporter.mjs")).href;

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const namePattern = (ids) => `^(${ids.map((id) => `${escapeRegex(id)} `).join("|")})`;

// The fields of a test:pass / test:fail event the wrapper understands (Node v26; probed). Any other field (expectFailure, which
// reports a throwing test as passed, or one a later Node adds) fails the run closed instead of being ignored.
const KNOWN_EVENT_KEYS = new Set(["name", "nesting", "testNumber", "testId", "parentId", "details", "tags", "classname", "line", "column", "file", "entryFile", "skip", "todo"]);

// the event file -> { entries: [{ok, name, directive, type}] } or { problem }
export function readEvents(text) {
  if (typeof text !== "string") return { problem: "the event file is missing" };
  if (!text.endsWith("\n")) return { problem: "the event file does not end in a newline" };
  const lines = text.slice(0, -1).split("\n");
  const entries = [];
  let ended = false;
  for (const line of lines) {
    if (ended) return { problem: "the event file has lines after its end marker" };
    let e;
    try { e = JSON.parse(line); } catch { return { problem: "the event file has a line that is not JSON" }; }
    if (e === null || typeof e !== "object") return { problem: "the event file has a line that is not an object" };
    if (e.event === "end") { ended = true; continue; }
    if (e.event !== "test:pass" && e.event !== "test:fail") return { problem: `the event file has an unknown event ${JSON.stringify(e.event)}` };
    if (typeof e.name !== "string") return { problem: "an event has no name" };
    if (!Array.isArray(e.keys)) return { problem: `the event ${JSON.stringify(e.name)} does not list its fields` };
    const unknown = e.keys.filter((k) => !KNOWN_EVENT_KEYS.has(k));
    if (unknown.length) return { problem: `the event ${JSON.stringify(e.name)} carries ${unknown.join(", ")}, a status the wrapper does not judge` };
    if (e.type !== "test" && e.type !== "suite") return { problem: `the event ${JSON.stringify(e.name)} has no test or suite type` };
    const directive = e.skip !== false && e.skip !== undefined ? "SKIP" : e.todo !== false && e.todo !== undefined ? "TODO" : null;
    entries.push({ ok: e.event === "test:pass", name: e.name, directive, type: e.type });
  }
  if (!ended) return { problem: "the event file has no end marker" };
  return { entries };
}

// the `ok`/`not ok` entry lines of a TAP report, at any depth, counted only (names come from the events) -> { all, failed }.
// Node escapes a newline in a name as "\n", so an entry line is never split; a count that differs from the events fails closed.
export function tapCounts(text) {
  let all = 0;
  let failed = 0;
  for (const line of String(text).split("\n")) {
    const m = /^ *(not ok|ok) \d+(?: |$)/.exec(line);
    if (!m) continue;
    all++;
    if (m[1] === "not ok") failed++;
  }
  return { all, failed };
}

// the verdict for each pin id -> { passed: [ids], failing: [ids], ok }
export function judge(entries, ids, childStatus) {
  const passed = [];
  const failing = [];
  for (const id of ids) {
    const mine = entries.filter((e) => e.name.startsWith(`${id} `));
    const tests = mine.filter((e) => e.type === "test");
    const bad = mine.some((e) => !e.ok || e.directive);
    if (!bad && tests.length === 1 && tests[0].ok && !tests[0].directive) passed.push(id);
    else failing.push(id);
  }
  const anyNotOk = entries.some((e) => !e.ok);
  return { passed, failing, ok: childStatus === 0 && !anyNotOk && failing.length === 0 };
}

export function expectTests({ argv, stdout, stderr, env = process.env, cwd = process.cwd() }) {
  const [file, ...ids] = argv;
  if (!file || ids.length === 0) {
    stderr.write("usage: expect-tests.mjs <test file> <pin id>...\n");
    return 2;
  }
  const abs = path.resolve(cwd, file);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "expect-tests-events-"));
  const eventFile = path.join(tmp, "events.jsonl");
  let run;
  let eventText;
  try {
    run = cp.spawnSync(process.execPath, [
      "--test",
      "--test-reporter=tap", "--test-reporter-destination=stdout",
      `--test-reporter=${REPORTER}`, `--test-reporter-destination=${eventFile}`,
      `--test-name-pattern=${namePattern(ids)}`, abs,
    ], {
      cwd: REPO_ROOT,
      // bytes, not text: the report is relayed exactly as the runner wrote it
      env: childEnv({}, env),
      maxBuffer: 256 * 1024 * 1024,
    });
    try {
      eventText = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(eventFile));
    } catch {
      eventText = undefined;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const tapBytes = run.stdout ?? Buffer.alloc(0);
  stdout.write(tapBytes);
  if (run.stderr?.length) stderr.write(run.stderr);
  // counting only looks for ASCII "ok"/"not ok" at a line start, which latin1 decodes one byte per character
  const tap = tapBytes.toString("latin1");
  if (run.error) stderr.write(`expect-tests: ${run.error.message}\n`);
  const events = readEvents(eventText);
  let problem = events.problem ?? null;
  if (!problem) {
    const counts = tapCounts(tap);
    const failedEvents = events.entries.filter((e) => !e.ok).length;
    if (counts.all !== events.entries.length || counts.failed !== failedEvents) {
      problem = `the TAP report has ${counts.all} entries (${counts.failed} not ok) but the runner reported ${events.entries.length} (${failedEvents} failed)`;
    }
  }
  const verdict = problem ? { passed: [], failing: ids, ok: false } : judge(events.entries, ids, run.status);
  const missing = verdict.failing.length ? `; missing or failing: ${verdict.failing.join(" ")}` : "";
  const note = problem ? `; ${problem}` : verdict.ok || verdict.failing.length ? "" : `; the run itself failed (exit ${run.status ?? run.signal})`;
  stdout.write(`${tap && !tap.endsWith("\n") ? "\n" : ""}expect-tests: ${file}: ${verdict.passed.join(" ") || "(none)"} passed${missing}${note}\n`);
  return verdict.ok ? 0 : 1;
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  process.exitCode = expectTests({ argv: process.argv.slice(2), stdout: process.stdout, stderr: process.stderr });
}
