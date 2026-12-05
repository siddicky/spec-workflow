#!/usr/bin/env node
// The pin gate of the S03 acceptance checks.
//
//   node test/helpers/require-pins.mjs --pins P-1.1,P-1.2 <test file>...
//
// Runs `node --test --test-reporter=tap <files>` itself, echoes its TAP unchanged, and exits 1 unless
//   - node exited 0,
//   - the stream ends with a `# fail 0` summary and has no `not ok` line, and
//   - for each pin id, exactly one passing test line (top level or subtest) has a name starting with that id and no
//     `# SKIP` or `# TODO`, and
//   - that passing line is a test, not a describe() suite: a suite passes even when every test inside it is skipped,
//     so a pin named on a suite is refused (read from the structured events, not the TAP text).
// It then prints `require-pins: <n> of <n> pins passed`. Each file is run on its own: a file that registers no tests (even beside a file that supplies every pin), a skipped pin and a pin that
// passes twice all fail. Usage errors exit 2.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The one way this gate identifies a file: an absolute path resolved from `cwd`, through symlinks when the file exists,
// so `./x.test.mjs`, `x.test.mjs`, `dir/../x.test.mjs` and the absolute path are the same file.
export function canonicalFile(name, cwd = process.cwd()) {
  const abs = path.resolve(cwd, name);
  try { return fs.realpathSync(abs); } catch { return abs; }
}

// -> { ok, problems, passed, total }
// Judges TAP text only. Which input file registered tests is NOT read from this text: a file name inside a TAP label is
// escaped (`#`, `\\`) and can hold a tab or newline, so the gate counts tests per file from structured events instead.
export function judgeTap(tap, pins, exitCode) {
  const problems = [];
  if (exitCode !== 0) problems.push(`node exited ${exitCode}`);
  const lines = tap.split(/\r?\n/);
  if (lines.some((l) => /^\s*not ok\b/.test(l))) problems.push("the TAP stream has a `not ok` line");
  const fails = lines.filter((l) => /^# fail \d+$/.test(l));
  if (!fails.length || fails[fails.length - 1] !== "# fail 0") problems.push("the TAP stream has no final `# fail 0` summary");
  const tests = lines.filter((l) => /^# tests \d+$/.test(l));
  if (!tests.length || tests.some((l) => l === "# tests 0")) problems.push("the TAP stream registers no tests");
  const named = lines.map((l) => /^\s*ok \d+ - (.*)$/.exec(l)).filter(Boolean).map((m) => m[1]);
  const passing = named.filter((name) => !/#\s*(SKIP|TODO)\b/i.test(name));
  let passed = 0;
  const credited = [];
  for (const pin of pins) {
    const startsWith = (name) => name.startsWith(pin) && !/[0-9A-Za-z]/.test(name[pin.length] ?? "");
    const count = passing.filter(startsWith).length;
    if (count === 1) { passed += 1; credited.push(pin); }
    else if (count === 0) problems.push(named.some(startsWith) ? `pin ${pin} is skipped or todo` : `pin ${pin} has no passing test`);
    else problems.push(`pin ${pin} passed ${count} times, expected exactly once`);
  }
  return { ok: problems.length === 0, problems, passed, total: pins.length, credited };
}

// A pin credited by the TAP text must belong to a test: a passing describe() suite named with the pin id credits
// nothing, because a suite passes with every test inside it skipped. -> one problem per such pin.
export function pinsOnSuites(events, pins) {
  const problems = [], suitePins = [];
  for (const pin of pins) {
    const startsWith = (name) => typeof name === "string" && name.startsWith(pin) && !/[0-9A-Za-z]/.test(name[pin.length] ?? "");
    const matching = events.filter((e) => e.type === "test:pass" && !e.skip && !e.todo && startsWith(e.name));
    if (matching.length && matching.every((e) => e.suite)) { problems.push(`pin ${pin} names a describe() suite, not a test`); suitePins.push(pin); }
  }
  return { problems, suitePins };
}

// Every input file is run on its own, so each file's own verdict counts: a file that registers zero tests fails the
// gate even when another file supplies every pin. Pins are counted over the TAP of all files together.
export function requirePins({ pins, files, stdout = process.stdout, stderr = process.stderr, cwd = process.cwd() }) {
  // a nested `node --test` must not believe it is a child of the runner that started this gate
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const reporter = fileURLToPath(new URL("./pin-events-reporter.mjs", import.meta.url));
  // node reports a file with no tests as one passing "test" whose name is the file itself; the runner holds both the
  // name and the `file` field as raw strings, so comparing the two fields of one event needs no path or TAP parsing.
  const registersTests = (events) => events.some((e) => e.name !== e.file);
  const runOne = (file) => new Promise((resolve) => {
    const eventsDir = fs.mkdtempSync(path.join(os.tmpdir(), "require-pins-"));
    const eventsFile = path.join(eventsDir, "events.jsonl");
    const args = ["--test", "--test-reporter=tap", "--test-reporter-destination=stdout", `--test-reporter=${reporter}`, `--test-reporter-destination=${eventsFile}`, canonicalFile(file, cwd)];
    const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let tap = "";
    const done = (code) => {
      let events = [];
      try { events = fs.readFileSync(eventsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { /* no events: no tests */ }
      fs.rmSync(eventsDir, { recursive: true, force: true });
      resolve({ file, tap, code, events });
    };
    child.stdout.on("data", (c) => { tap += c; stdout.write(c); });
    child.stderr.on("data", (c) => stderr.write(c));
    child.on("error", (err) => done(`error: ${err.message}`));
    child.on("close", (code, signal) => done(signal ? `signal ${signal}` : code));
  });
  return (async () => {
    const problems = [];
    let combined = "";
    const allEvents = [];
    for (const file of files) {
      const r = await runOne(file);
      const own = judgeTap(r.tap, [], r.code);
      for (const p of own.problems) problems.push(`${file}: ${p}`);
      if (!registersTests(r.events)) problems.push(`${file}: the file registers no tests`);
      combined += `${r.tap}\n`;
      allEvents.push(...r.events);
    }
    // the pins are judged on the combined stream; per-file exit codes and summaries were judged above
    const pinVerdict = judgeTap(combined, pins, 0);
    for (const p of pinVerdict.problems) if (!/^the TAP stream has no final/.test(p)) problems.push(p);
    const onSuites = pinsOnSuites(allEvents, pins);
    problems.push(...onSuites.problems);
    // a pin on a suite is not passed, whatever the TAP text credited
    const passed = pinVerdict.credited.filter((pin) => !onSuites.suitePins.includes(pin)).length;
    for (const p of problems) stderr.write(`require-pins: ${p}\n`);
    stdout.write(`require-pins: ${passed} of ${pinVerdict.total} pins passed\n`);
    return problems.length ? 1 : 0;
  })();
}

function parse(argv) {
  const files = [];
  let pins = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--pins") pins = (argv[++i] ?? "").split(",").map((p) => p.trim()).filter(Boolean);
    else if (argv[i].startsWith("--")) return null;
    else files.push(argv[i]);
  }
  if (!pins?.length || !files.length || new Set(pins).size !== pins.length) return null;
  return { pins, files };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const parsed = parse(process.argv.slice(2));
  if (!parsed) {
    process.stderr.write("usage: require-pins.mjs --pins <id,id,...> <test file>...\n");
    process.exit(2);
  }
  process.exit(await requirePins(parsed));
}
