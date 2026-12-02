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
// It then prints `require-pins: <n> of <n> pins passed`. A file that registers no tests, a skipped pin and a pin that
// passes twice all fail. Usage errors exit 2.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// -> { ok, problems, passed, total }
export function judgeTap(tap, pins, exitCode) {
  const problems = [];
  if (exitCode !== 0) problems.push(`node exited ${exitCode}`);
  const lines = tap.split(/\r?\n/);
  if (lines.some((l) => /^\s*not ok\b/.test(l))) problems.push("the TAP stream has a `not ok` line");
  const fails = lines.filter((l) => /^# fail \d+$/.test(l));
  if (!fails.length || fails[fails.length - 1] !== "# fail 0") problems.push("the TAP stream has no final `# fail 0` summary");
  const named = lines.map((l) => /^\s*ok \d+ - (.*)$/.exec(l)).filter(Boolean).map((m) => m[1]);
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

export function requirePins({ pins, files, stdout = process.stdout, stderr = process.stderr, cwd = process.cwd() }) {
  return new Promise((resolve) => {
    // a nested `node --test` must not believe it is a child of the runner that started this gate
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ["--test", "--test-reporter=tap", ...files], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let tap = "";
    child.stdout.on("data", (c) => { tap += c; stdout.write(c); });
    child.stderr.on("data", (c) => stderr.write(c));
    child.on("error", (err) => {
      stderr.write(`require-pins: cannot run node: ${err.message}\n`);
      resolve(1);
    });
    child.on("close", (code, signal) => {
      const verdict = judgeTap(tap, pins, signal ? `signal ${signal}` : code);
      for (const p of verdict.problems) stderr.write(`require-pins: ${p}\n`);
      stdout.write(`require-pins: ${verdict.passed} of ${verdict.total} pins passed\n`);
      resolve(verdict.ok ? 0 : 1);
    });
  });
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
