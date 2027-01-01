#!/usr/bin/env node
import { parseArgs } from "node:util";
import { reachableTests } from "../server/reachability.mjs";

const USAGE = "usage: reachable-tests.mjs --repo <dir> [--base <sha>] [--head <sha>] [--changed <csv>] [--test-paths <json>] [--json]";

class UsageError extends Error {}

function parseFlags(args) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        repo: { type: "string" }, base: { type: "string" }, head: { type: "string" }, changed: { type: "string" },
        "test-paths": { type: "string", default: "[]" }, json: { type: "boolean", default: false },
      },
    }));
  } catch (e) {
    throw new UsageError(e.message);
  }
  const { repo, base = null, head = null, changed, json } = values;
  if (!repo) throw new UsageError("--repo is missing");
  if (head !== null && base === null) throw new UsageError("--head needs --base");

  let testGlobs;
  try {
    testGlobs = JSON.parse(values["test-paths"]);
  } catch {
    testGlobs = null;
  }
  if (!Array.isArray(testGlobs) || testGlobs.some((glob) => typeof glob !== "string")) throw new UsageError("--test-paths takes a JSON list of globs");

  const changedFiles = changed === undefined ? null : changed.split(",").map((file) => file.trim()).filter(Boolean);
  return { json, query: { repo, base, head, changedFiles, testGlobs } };
}

try {
  const { json, query } = parseFlags(process.argv.slice(2));
  const found = reachableTests(query);
  process.stdout.write(json ? `${JSON.stringify(found, null, 2)}\n` : found.tests.map((file) => `${file}\n`).join(""));
  if (!json && found.fallback_all) process.stderr.write(`every test: ${found.fallback_reason}\n`);
} catch (e) {
  process.stderr.write(`${e.message}\n${e instanceof UsageError ? `${USAGE}\n` : ""}`);
  process.exitCode = e instanceof UsageError ? 2 : 1;
}
