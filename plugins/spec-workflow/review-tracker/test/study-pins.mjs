#!/usr/bin/env node
// Pin runner for the AC checks (PD-12): node test/study-pins.mjs <P-n> <test files...>
//
// Runs `node --test --test-reporter=tap --test-name-pattern="^P-n\." <files>`, prints its TAP unchanged,
// then exits 1 (and names the ids on stderr) when
//   - a pin id of AC-n has no credited test: an `ok` test whose name starts with that id and a space and whose TAP line
//     carries no `# SKIP` / `# TODO` directive (a suite with no passing, non-skipped, non-todo test inside it never credits), or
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

// TAP result lines: "<indent>[not ]ok N - name[ # SKIP|TODO ...]"; the name escapes a literal "#" as "\#".
const lines = tap.split("\n");
const credited = new Set();
const notOk = [];
const okBelow = new Map(); // indent -> credited-ok results seen at that indent since the parent's own result line
for (let i = 0; i < lines.length; i++) {
  const m = /^( *)(not )?ok \d+(?: - (.*))?$/.exec(lines[i]);
  if (!m) continue;
  const indent = m[1].length;
  let name = m[3] ?? "";
  let directive = "";
  for (let k = 0; k < name.length; k++) {
    if (name[k] === "#" && name[k - 1] !== "\\") {
      directive = name.slice(k + 1).trim();
      name = name.slice(0, k);
      break;
    }
  }
  name = name.trim();
  const plain = !/^(SKIP|TODO)\b/i.test(directive);
  const failed = Boolean(m[2]);
  // the YAML block under the line says whether it is a suite
  let isSuite = false;
  for (let j = i + 1; j < lines.length && /^ +(---|\.\.\.|[a-z_]+:)/.test(lines[j]) && lines[j].search(/\S/) > indent; j++) {
    if (/^\s+type: 'suite'/.test(lines[j])) isSuite = true;
    if (/^\s+\.\.\.$/.test(lines[j])) break;
  }
  const kids = okBelow.get(indent + 4) ?? 0;
  for (const key of [...okBelow.keys()]) if (key > indent) okBelow.delete(key);
  const good = !failed && plain && (!isSuite || kids > 0);
  if (failed) notOk.push(name || lines[i].trim());
  if (good) okBelow.set(indent, (okBelow.get(indent) ?? 0) + 1); // a suite without a credited test inside never counts for its parent
  if (good) for (const id of ids) if (name.startsWith(`${id} `)) credited.add(id);
}

const missing = ids.filter((id) => !credited.has(id));
if (missing.length > 0) process.stderr.write(`study-pins: no passing test (not skipped, not todo) for ${missing.join(", ")}\n`);
if (notOk.length > 0) process.stderr.write(`study-pins: not ok: ${notOk.join("; ")}\n`);
process.exitCode = missing.length > 0 || notOk.length > 0 ? 1 : (run.status ?? 1);
