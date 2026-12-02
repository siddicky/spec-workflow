#!/usr/bin/env node
// The pin gate of the S03 acceptance checks.
//
//   node test/helpers/require-pins.mjs --pins P-1.1,P-1.2 <test file>...
//
// Runs `node --test --test-reporter=tap <files>` itself, echoes its TAP unchanged, and exits 1 unless
//   - node exited 0,
//   - the stream ends with a `# fail 0` summary and has no `not ok` line, and
//   - for each pin id, exactly one passing test line (top level or subtest) has a name starting with that id and no
//     `# SKIP` or `# TODO`.
// It then prints `require-pins: <n> of <n> pins passed`. Each file is run on its own: a file that registers no tests (even beside a file that supplies every pin), a skipped pin and a pin that
// passes twice all fail. Usage errors exit 2.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The one way this gate identifies a file: an absolute path resolved from `cwd`, through symlinks when the file exists,
// so `./x.test.mjs`, `x.test.mjs`, `dir/../x.test.mjs` and the absolute path are the same file.
export function canonicalFile(name, cwd = process.cwd()) {
  const abs = path.resolve(cwd, name);
  try { return fs.realpathSync(abs); } catch { return abs; }
}

// node's TAP reporter escapes `\` and `#` in a test name; undo that so a label that is a file name compares with the path
export function untapEscapes(label) {
  return label.replace(/\\([\\#])/g, "$1");
}

// -> { ok, problems, passed, total }
// `file` is the input file the stream came from: node reports a file with no tests as one passing "test" named after the
// file itself, so a stream whose only named test is the file counts as registering none.
export function judgeTap(tap, pins, exitCode, file = null, cwd = process.cwd()) {
  const problems = [];
  if (exitCode !== 0) problems.push(`node exited ${exitCode}`);
  const lines = tap.split(/\r?\n/);
  if (lines.some((l) => /^\s*not ok\b/.test(l))) problems.push("the TAP stream has a `not ok` line");
  const fails = lines.filter((l) => /^# fail \d+$/.test(l));
  if (!fails.length || fails[fails.length - 1] !== "# fail 0") problems.push("the TAP stream has no final `# fail 0` summary");
  const tests = lines.filter((l) => /^# tests \d+$/.test(l));
  if (!tests.length || tests.some((l) => l === "# tests 0")) problems.push("the TAP stream registers no tests");
  const named = lines.map((l) => /^\s*ok \d+ - (.*)$/.exec(l)).filter(Boolean).map((m) => m[1]);
  const self = file === null ? null : canonicalFile(file, cwd);
  if (self !== null && !named.some((name) => canonicalFile(untapEscapes(name), cwd) !== self)) problems.push("the file registers no tests");
  const passing = named.filter((name) => !/#\s*(SKIP|TODO)\b/i.test(name));
  let passed = 0;
  for (const pin of pins) {
    const startsWith = (name) => name.startsWith(pin) && !/[0-9A-Za-z]/.test(name[pin.length] ?? "");
    const count = passing.filter(startsWith).length;
    if (count === 1) passed += 1;
    else if (count === 0) problems.push(named.some(startsWith) ? `pin ${pin} is skipped or todo` : `pin ${pin} has no passing test`);
    else problems.push(`pin ${pin} passed ${count} times, expected exactly once`);
  }
  return { ok: problems.length === 0, problems, passed, total: pins.length };
}

// Every input file is run on its own, so each file's own verdict counts: a file that registers zero tests fails the
// gate even when another file supplies every pin. Pins are counted over the TAP of all files together.
export function requirePins({ pins, files, stdout = process.stdout, stderr = process.stderr, cwd = process.cwd() }) {
  // a nested `node --test` must not believe it is a child of the runner that started this gate
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const runOne = (file) => new Promise((resolve) => {
    const child = spawn(process.execPath, ["--test", "--test-reporter=tap", canonicalFile(file, cwd)], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let tap = "";
    child.stdout.on("data", (c) => { tap += c; stdout.write(c); });
    child.stderr.on("data", (c) => stderr.write(c));
    child.on("error", (err) => resolve({ file, tap, code: `error: ${err.message}` }));
    child.on("close", (code, signal) => resolve({ file, tap, code: signal ? `signal ${signal}` : code }));
  });
  return (async () => {
    const problems = [];
    let combined = "";
    for (const file of files) {
      const r = await runOne(file);
      const own = judgeTap(r.tap, [], r.code, file, cwd);
      for (const p of own.problems) problems.push(`${file}: ${p}`);
      combined += `${r.tap}\n`;
    }
    // the pins are judged on the combined stream; per-file exit codes and summaries were judged above
    const pinVerdict = judgeTap(combined, pins, 0);
    for (const p of pinVerdict.problems) if (!/^the TAP stream has no final/.test(p)) problems.push(p);
    for (const p of problems) stderr.write(`require-pins: ${p}\n`);
    stdout.write(`require-pins: ${pinVerdict.passed} of ${pinVerdict.total} pins passed\n`);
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
