#!/usr/bin/env node
// Verifies the KI-69 trace fixtures without Java.
// Usage: verify-traces.mjs [--fixture <file>]... [--model-dir <dir>]
//        verify-traces.mjs --dump <dot file> --fixture <file>   (compares a raw TLC dump with the fixture by content)
// Exit 0 when every fixture is accepted (or the dump matches), 1 on any problem, 2 on a usage error.
import fs from "node:fs";
import path from "node:path";
import { FIXTURE_FILES, MODEL_DIR, compareDumpWithFixture, loadFixture } from "./traces.mjs";

const USAGE = "usage: verify-traces.mjs [--fixture <file>]... [--model-dir <dir>] | --dump <dot file> --fixture <file>";

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = { fixtures: [], modelDir: MODEL_DIR, dump: null };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new UsageError(`${flag} needs a value`);
      return path.resolve(argv[++i]);
    };
    if (flag === "--fixture") opts.fixtures.push(value());
    else if (flag === "--model-dir") opts.modelDir = value();
    else if (flag === "--dump") opts.dump = value();
    else throw new UsageError(`unknown argument ${flag}`);
  }
  if (opts.dump && opts.fixtures.length !== 1) throw new UsageError("--dump needs exactly one --fixture");
  return opts;
}

function verifyDump(dumpFile, fixtureFile, out) {
  let fixture;
  let dot;
  try {
    fixture = JSON.parse(fs.readFileSync(fixtureFile, "utf8"));
    dot = fs.readFileSync(dumpFile, "utf8");
  } catch (err) {
    out.push(err.message);
    return 1;
  }
  if (fixture === null || typeof fixture !== "object" || Array.isArray(fixture)) {
    out.push(`fixture ${fixtureFile} is not a JSON object`);
    return 1;
  }
  let difference;
  try {
    difference = compareDumpWithFixture(dot, fixture);
  } catch (err) {
    out.push(`cannot read dump ${dumpFile}: ${err.message}`);
    return 1;
  }
  if (difference) {
    out.push(`dump differs from ${fixtureFile}: ${difference}`);
    return 1;
  }
  out.push(`dump ok: ${typeof fixture.config === "string" ? fixture.config : JSON.stringify(fixture.config)}`);
  return 0;
}

function verifyFixtures(files, modelDir, out) {
  let status = 0;
  for (const file of files) {
    const { fixture, problems } = loadFixture(file, { modelDir });
    if (problems.length) {
      status = 1;
      for (const p of problems) out.push(`${file}: ${p}`);
      continue;
    }
    const { states, non_stutter_edges } = fixture.counts;
    out.push(`traces ok: ${fixture.config} ${states} states, ${non_stutter_edges} transitions, ${fixture.traces.length} traces`);
  }
  return status;
}

function main(argv) {
  const out = [];
  let status;
  try {
    const opts = parseArgs(argv);
    status = opts.dump
      ? verifyDump(opts.dump, opts.fixtures[0], out)
      : verifyFixtures(opts.fixtures.length ? opts.fixtures : Object.values(FIXTURE_FILES), opts.modelDir, out);
  } catch (err) {
    if (out.length) process.stdout.write(`${out.join("\n")}\n`);
    process.stderr.write(err instanceof UsageError ? `verify-traces: ${err.message}\n${USAGE}\n` : `verify-traces: ${err.stack}\n`);
    return 2;
  }
  if (out.length) process.stdout.write(`${out.join("\n")}\n`);
  return status;
}

process.exitCode = main(process.argv.slice(2));
