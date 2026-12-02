#!/usr/bin/env node
// Pin runner for the AC checks (PD-12): node test/study-pins.mjs <P-n> <test files...>
//
// Runs `node --test --test-reporter=tap --test-name-pattern="^P-n\." <files>`, prints its TAP unchanged,
// then exits 1 (and names the ids on stderr) when
//   - a pin id of AC-n has no credited test: an `ok` test whose name starts with that id and a space and whose TAP line
//     carries no `# SKIP` / `# TODO` directive (a suite never credits, nor a test under a skipped or todo one), or
//   - any test is `not ok`;
// otherwise it exits with the runner's own status. It reads nothing else (not the plan) and writes nothing.

import { spawnSync } from "node:child_process";

// The plan's `## Pins` inventory, copied exactly: the pin ids of each AC.
const PINS = {
  "P-1": ["P-1.1", "P-1.2", "P-1.3", "P-1.4", "P-1.5", "P-1.6"],
  "P-2": ["P-2.1", "P-2.2", "P-2.3", "P-2.4", "P-2.5"],
  "P-3": ["P-3.1", "P-3.2", "P-3.3", "P-3.4", "P-3.5", "P-3.6", "P-3.7"],
  "P-4": ["P-4.1", "P-4.2", "P-4.3", "P-4.4", "P-4.5", "P-4.6", "P-4.7"],
  "P-5": ["P-5.1", "P-5.2", "P-5.3", "P-5.4", "P-5.5", "P-5.6"],
  "P-6": ["P-6.1", "P-6.2", "P-6.3", "P-6.4"],
  "P-7": ["P-7.1", "P-7.2", "P-7.3"],
  "P-8": ["P-8.1", "P-8.2", "P-8.3", "P-8.4"],
  "P-9": ["P-9.1", "P-9.2", "P-9.3", "P-9.4", "P-9.5", "P-9.6"],
  "P-10": ["P-10.1", "P-10.2", "P-10.3", "P-10.4"],
  "P-11": ["P-11.1", "P-11.2", "P-11.3", "P-11.4", "P-11.5", "P-11.6"],
  "P-12": ["P-12.1", "P-12.2", "P-12.3", "P-12.4"],
  "P-13": ["P-13.1", "P-13.2", "P-13.3"],
};

const [group, ...files] = process.argv.slice(2);
if (!group || !Object.hasOwn(PINS, group) || files.length === 0) {
  process.stderr.write(`usage: node study-pins.mjs <${Object.keys(PINS).join("|")}> <test files...>\n`);
  process.exit(2);
}
const ids = PINS[group];

const env = { ...process.env };
delete env.NODE_TEST_CONTEXT; // run from inside a node:test file, the inner run must still report TAP on its own stdout
const run = spawnSync(
  process.execPath,
  ["--test", "--test-reporter=tap", `--test-name-pattern=^${group}\\.`, ...files],
  { encoding: "utf8", env, maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "inherit"] },
);
const tap = run.stdout ?? "";
process.stdout.write(tap);

// The one rule: a pin id is credited only by a real test (a leaf test point, YAML `type: 'test'`, never a suite), whose
// result line is `ok`, whose name exactly as Node printed it (no trimming, unescaping or other normalising) starts with the
// pin id and a space, whose line carries no `# SKIP` / `# TODO` directive, and which has no skipped or todo ancestor.
//
// TAP shape (Node's reporter): children are printed before their parent's result line, every result line is
// "<indent>[not ]ok N - <name>[ # SKIP|TODO ...]" followed by a YAML block ("<indent+2>---" ... "<indent+2>...") that holds
// `type:`. In the printed name Node escapes "\" as "\\" and "#" as "\#"; a bare "#" starts the directive.
function parseResult(line) {
  const m = /^( *)(not )?ok \d+(?: - (.*))?$/.exec(line);
  if (!m) return null;
  const text = m[3] ?? "";
  let name = text;
  let directive = "";
  for (let k = 0; k < text.length; k++) {
    if (text[k] === "\\") k++; // an escaped character never starts the directive
    else if (text[k] === "#") {
      name = text.slice(0, k > 0 && text[k - 1] === " " ? k - 1 : k); // Node prints "<name> # <DIRECTIVE>": drop only that separator
      directive = text.slice(k + 1).trim();
      break;
    }
  }
  return { indent: m[1].length, failed: Boolean(m[2]), name, directive, line: line.trim() };
}

const lines = tap.split("\n");
const results = [];
let pending = []; // results whose parent's result line has not been seen yet
for (let i = 0; i < lines.length; i++) {
  const r = parseResult(lines[i]);
  if (!r) continue;
  // the YAML block right under the line: only its own `type:` key (exactly two columns in) counts, and nothing inside it is a result
  const pad = " ".repeat(r.indent + 2);
  r.type = "";
  if (lines[i + 1] === `${pad}---`) {
    let j = i + 2;
    for (; j < lines.length && lines[j] !== `${pad}...`; j++) {
      const t = /^ *type: (['"]?)(\w+)\1$/.exec(lines[j]);
      if (t && lines[j].search(/\S/) === pad.length) r.type = t[2];
    }
    i = j;
  }
  r.descendants = pending.filter((p) => p.indent > r.indent);
  pending = pending.filter((p) => p.indent <= r.indent);
  pending.push(r);
  results.push(r);
}

const credited = new Set();
const notOk = [];
const tainted = new Set(); // everything under a skipped or todo result
for (const r of results) {
  if (r.directive !== "" && /^(SKIP|TODO)\b/i.test(r.directive)) for (const d of r.descendants) tainted.add(d);
}
for (const r of results) {
  if (r.failed) notOk.push(r.name || r.line);
  if (r.failed || r.directive !== "" || r.type !== "test" || tainted.has(r)) continue;
  for (const id of ids) if (r.name.startsWith(`${id} `)) credited.add(id);
}

const missing = ids.filter((id) => !credited.has(id));
if (missing.length > 0) process.stderr.write(`study-pins: no passing test (not skipped, not todo) for ${missing.join(", ")}\n`);
if (notOk.length > 0) process.stderr.write(`study-pins: not ok: ${notOk.join("; ")}\n`);
process.exitCode = missing.length > 0 || notOk.length > 0 ? 1 : (run.status ?? 1);
