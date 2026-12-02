#!/usr/bin/env node
// Pin runner for the AC checks (PD-12): node test/study-pins.mjs <P-n> <test files...>
//
// Runs `node --test --test-reporter=tap --test-name-pattern="^P-n\." <files>`, prints its TAP unchanged,
// then exits 1 (and names the ids on stderr) when
//   - a pin id of AC-n has no credited test: an `ok` completed test case (never a suite, never a parent of subtests) whose name
//     starts with that id and a space and whose TAP line carries no `# SKIP` / `# TODO` / `# EXPECTED FAILURE` directive, or
//   - any test is `not ok`, or
//   - Node executed zero tests (no passing or failing test case in its summary);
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

// The one rule: a pin id is credited exactly when there is a LEAF test point (one with no other test point nested under it,
// derived from the report's structure, whatever Node calls it) whose YAML block says `type: 'test'` (a suite, e.g. an empty
// describe(), never credits), whose result line is `ok`, whose directive is not SKIP, TODO or EXPECTED FAILURE, and whose name exactly as Node printed it (no trimming, unescaping or other
// normalising, no pattern over it) starts with the pin id and a space. Nothing else credits, and nothing in the rule is
// refused. A result line without Node's YAML block (a forged line in test output) is not a test point.
//
// TAP shape (Node's reporter): children are printed before their parent's result line, every result line is
// "<indent>[not ]ok N - <name>[ # SKIP|TODO ...]" followed by a YAML block ("<indent+2>---" ... "<indent+2>...") that holds
// `type:`. In the printed name Node escapes "\" as "\\" and "#" as "\#"; a bare "#" starts the directive.
// The line is taken apart by position, never by a pattern over the name: "." in a regex rejects U+2028, U+2029 and the like.
function parseResult(line) {
  let p = 0;
  while (line[p] === " ") p++;
  const indent = p;
  const failed = line.startsWith("not ok ", p);
  if (failed) p += 7;
  else if (line.startsWith("ok ", p)) p += 3;
  else return null;
  const digits = p;
  while (line[p] >= "0" && line[p] <= "9") p++;
  if (p === digits) return null;
  let text = "";
  if (p < line.length) {
    if (!line.startsWith(" - ", p)) return null;
    text = line.slice(p + 3);
  }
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
  return { indent, failed, name, directive, line: line.trim() };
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
// Only these TAP directives, spelled as Node prints them, withhold credit: SKIP, TODO and EXPECTED FAILURE (a test that threw).
const withholds = (directive) => /^(SKIP|TODO|EXPECTED FAILURE)( |$)/.test(directive);
for (const r of results) {
  if (r.failed) notOk.push(r.name || r.line);
  if (r.failed || withholds(r.directive) || r.type !== "test") continue; // type "" = no YAML block (not a line Node reported); "suite" = a suite, never a test case
  if (r.descendants.length > 0) continue; // a parent never credits; only a leaf does, whatever Node calls it
  for (const id of ids) if (r.name.startsWith(`${id} `)) credited.add(id);
}

// The summary counters Node prints last (a fixture printing "# pass 7" earlier does not count); a missing counter counts as zero tests.
const counter = (k) => Number([...tap.matchAll(new RegExp(`^# ${k} (\\d+)\\s*$`, "gm"))].at(-1)?.[1] ?? NaN);
const executed = counter("pass") + counter("fail");
const noTests = !(executed > 0);

const missing = ids.filter((id) => !credited.has(id));
if (noTests) process.stderr.write("study-pins: Node executed zero tests\n");
if (missing.length > 0) process.stderr.write(`study-pins: no passing test (not skipped, not todo, not expected failure) for ${missing.join(", ")}\n`);
if (notOk.length > 0) process.stderr.write(`study-pins: not ok: ${notOk.join("; ")}\n`);
process.exitCode = missing.length > 0 || notOk.length > 0 || noTests ? 1 : (run.status ?? 1);
