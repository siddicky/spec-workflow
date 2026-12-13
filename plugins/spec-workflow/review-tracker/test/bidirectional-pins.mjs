#!/usr/bin/env node
// Pin runner for the bidirectional reliability AC checks: node test/bidirectional-pins.mjs <P-n> <test files...>
import { spawnSync } from "node:child_process";

const PINS = {
  "P-1": ["P-1.1", "P-1.2", "P-1.3"],
  "P-2": ["P-2.1", "P-2.2", "P-2.3"],
  "P-3": ["P-3.1", "P-3.2", "P-3.3"],
  "P-4": ["P-4.1", "P-4.2"],
  "P-5": ["P-5.1", "P-5.2"],
  "P-6": ["P-6.1", "P-6.2"],
  "P-7": ["P-7.1", "P-7.2"],
  "P-9": ["P-9.1"],
};

const [group, ...files] = process.argv.slice(2);
if (!group || !Object.hasOwn(PINS, group) || files.length === 0) {
  process.stderr.write(`usage: node bidirectional-pins.mjs <${Object.keys(PINS).join("|")}> <test files...>\n`);
  process.exit(2);
}
const ids = PINS[group];

const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const run = spawnSync(
  process.execPath,
  ["--test", "--test-reporter=tap", `--test-name-pattern=^${group}\\.`, ...files],
  { encoding: "utf8", env, maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "inherit"] },
);
const tap = run.stdout ?? "";
process.stdout.write(tap);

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
    if (text[k] === "\\") k++;
    else if (text[k] === "#") {
      name = text.slice(0, k > 0 && text[k - 1] === " " ? k - 1 : k);
      directive = text.slice(k + 1).trim();
      break;
    }
  }
  return { indent, failed, name, directive, line: line.trim() };
}

const lines = tap.split("\n");
const results = [];
let pending = [];
for (let i = 0; i < lines.length; i++) {
  const r = parseResult(lines[i]);
  if (!r) continue;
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
const withholds = (directive) => /^(SKIP|TODO|EXPECTED FAILURE)( |$)/.test(directive);
for (const r of results) {
  if (r.failed) notOk.push(r.name || r.line);
  if (r.failed || withholds(r.directive) || r.type !== "test") continue;
  if (r.descendants.length > 0) continue;
  for (const id of ids) if (r.name.startsWith(`${id} `)) credited.add(id);
}

const counter = (k) => Number([...tap.matchAll(new RegExp(`^# ${k} (\\d+)\\s*$`, "gm"))].at(-1)?.[1] ?? NaN);
const executed = counter("pass") + counter("fail");
const noTests = !(executed > 0);

const missing = ids.filter((id) => !credited.has(id));
if (noTests) process.stderr.write("bidirectional-pins: Node executed zero tests\n");
if (missing.length > 0) process.stderr.write(`bidirectional-pins: no passing test (not skipped, not todo, not expected failure) for ${missing.join(", ")}\n`);
if (notOk.length > 0) process.stderr.write(`bidirectional-pins: not ok: ${notOk.join("; ")}\n`);
process.exitCode = missing.length > 0 || notOk.length > 0 || noTests ? 1 : (run.status ?? 1);
