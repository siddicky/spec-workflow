#!/usr/bin/env node
// Verifies the KI-69 trace fixtures without Java.
// Usage: verify-traces.mjs [--fixture <file>]... [--model-dir <dir>]
//        verify-traces.mjs --dump <dot file> --fixture <file>   (compares a raw TLC dump with the fixture by content)
// Exit 0 when every fixture is accepted (or the dump matches), 1 on any problem, 2 on a usage error.
import fs from "node:fs";
import path from "node:path";
import { FIXTURE_FILES, MODEL_DIR, compareDumpWithFixture, loadFixture } from "./traces.mjs";

function usage(message) {
  process.stderr.write(`verify-traces: ${message}\nusage: verify-traces.mjs [--fixture <file>]... [--model-dir <dir>] | --dump <dot file> --fixture <file>\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { fixtures: [], modelDir: MODEL_DIR, dump: null };
  for (let i = 0; i < argv.length; i++) {
    const value = () => (i + 1 < argv.length ? path.resolve(argv[++i]) : usage(`${argv[i]} needs a value`));
    if (argv[i] === "--fixture") opts.fixtures.push(value());
    else if (argv[i] === "--model-dir") opts.modelDir = value();
    else if (argv[i] === "--dump") opts.dump = value();
    else usage(`unknown argument ${argv[i]}`);
  }
  return opts;
}

function verifyDump(dumpFile, fixtureFile) {
  let fixture;
  let dot;
  try {
    fixture = JSON.parse(fs.readFileSync(fixtureFile, "utf8"));
    dot = fs.readFileSync(dumpFile, "utf8");
  } catch (err) {
    process.stdout.write(`${err.message}\n`);
    return 1;
  }
  let difference;
  try {
    difference = compareDumpWithFixture(dot, fixture);
  } catch (err) {
    process.stdout.write(`cannot read dump ${dumpFile}: ${err.message}\n`);
    return 1;
  }
  if (difference) {
    process.stdout.write(`dump differs from ${fixtureFile}: ${difference}\n`);
    return 1;
  }
  process.stdout.write(`dump ok: ${fixture.config}\n`);
  return 0;
}

function verifyFixtures(files, modelDir) {
  let failed = false;
  for (const file of files) {
    const { fixture, problems } = loadFixture(file, { modelDir });
    if (problems.length) {
      failed = true;
      for (const p of problems) process.stdout.write(`${file}: ${p}\n`);
      continue;
    }
    const { states, non_stutter_edges } = fixture.counts;
    process.stdout.write(`traces ok: ${fixture.config} ${states} states, ${non_stutter_edges} transitions, ${fixture.traces.length} traces\n`);
  }
  return failed ? 1 : 0;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.dump) {
  if (opts.fixtures.length !== 1) usage("--dump needs exactly one --fixture");
  process.exit(verifyDump(opts.dump, opts.fixtures[0]));
}
process.exit(verifyFixtures(opts.fixtures.length ? opts.fixtures : Object.values(FIXTURE_FILES), opts.modelDir));
