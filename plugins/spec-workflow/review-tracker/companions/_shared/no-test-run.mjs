#!/usr/bin/env node
// PreToolUse hook of every Claude lane: a lane does not run the whole suite without the operator's permission (operator
// rule, 2026-12-03, narrowed the same day: "You only need permission to run --all, ok to run categories without
// approval"). Refuses `node-tests.sh --all`, and `node --test` with no test file, a directory, a glob or a missing path
// (each runs everything it discovers). Tier runs (`node-tests.sh`, `--default`, `--regression`, `--property`) and
// `node --test <existing test files>` are not refused. Shell redirections (`2>&1`, `> f`, `2>/dev/null`) are not files.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const shq = (s) => "'" + s.replaceAll("'", "'\"'\"'") + "'";
// the command the lane launcher puts in the executor's --settings
// Behind a POSIX sh prefilter (no-test-run.sh) that starts Node only for an event it could block; the bare Node command
// is used if the prefilter file is missing.
const SELF = fileURLToPath(import.meta.url);
const PREFILTER = path.join(path.dirname(SELF), "no-test-run.sh");
export const NO_TEST_RUN_HOOK_NODE = `${shq(process.execPath)} ${shq(SELF)}`;
export const NO_TEST_RUN_HOOK = fs.existsSync(PREFILTER) ? `/bin/sh ${shq(PREFILTER)} ${shq(process.execPath)} ${shq(SELF)}` : NO_TEST_RUN_HOOK_NODE;

// flags of `node --test` that take their value in the next word
const NODE_VALUE_FLAGS = new Set(["--import", "-r", "--require", "--test-name-pattern", "--test-reporter-destination", "--test-shard", "--experimental-test-coverage"]);
const TEST_FILE = /\.(test|spec)\.(m|c)?jsx?$|^.+\/test-.+\.mjs$/;

// shell-like words: a quoted span stays one word (so a quoted --test-name-pattern value is not read as test files)
function words(segment) {
  const out = [];
  for (const m of segment.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3].replaceAll(/["'`]/g, ""));
  return out.filter((w) => w !== "");
}

// why `command` is refused, or null
export function blockedReason(command, cwd = process.cwd()) {
  let dir = cwd;
  for (const raw of command.split(/\|\||&&|;|\n|\||\$\(|`/)) {
    const segment = raw.trim();
    const cd = /^(?:\(\s*)?cd\s+(\S+)\s*\)?$/.exec(segment);
    if (cd) {
      if (cd[1] !== "-") dir = path.resolve(dir, cd[1].replaceAll(/^["']|["']$/g, ""));
      continue;
    }
    const w = [];
    const all = words(segment);
    for (let i = 0; i < all.length; i++) {
      const x = all[i];
      if (/^\d*(?:>>?|<)&?\d*$/.test(x) || /^&>>?$/.test(x)) { i++; continue; } // `>`, `2>`, `<`: the target is the next word
      if (/^(?:\d*(?:>>?|<)|&>>?)/.test(x)) continue; // `2>&1`, `>out`, `2>/dev/null`, `&>log`
      w.push(x);
    }
    if (w.some((x) => /(^|\/)node-tests\.sh$/.test(x)) && w.includes("--all")) return "node-tests.sh --all runs the full suite (operator permission needed)";
    const at = w.indexOf("--test");
    if (at < 0) continue;
    if (!w.slice(0, at).some((x) => /(^|\/)node$/.test(x))) continue;
    const files = [];
    for (let i = at + 1; i < w.length; i++) {
      const x = w[i];
      if (x === "--") break;
      if (NODE_VALUE_FLAGS.has(x)) { i++; continue; }
      if (!x.startsWith("-")) files.push(x.replace(/\)+$/, ""));
    }
    if (!files.length) return "node --test with no test file runs every test it discovers";
    for (const f of files) {
      let stat;
      try { stat = fs.statSync(path.resolve(dir, f)); } catch { stat = null; }
      if (!stat?.isFile()) return `node --test names a directory, a glob or a missing path (${f})`;
      if (!TEST_FILE.test(f)) return `node --test names a file that is not a test file (${f})`;
    }
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let event = {};
  try { event = JSON.parse(fs.readFileSync(0, "utf8")); } catch { event = {}; }
  if (event.tool_name === "Bash") {
    const why = blockedReason(String(event.tool_input?.command ?? ""), event.cwd || process.cwd());
    if (why) {
      process.stderr.write(`Blocked by the operator's rule: a lane does not run the whole test suite (${why}). Run a tier (node-tests.sh --default, --regression or --property) or name the test files. Do not work around this.\n`);
      process.exit(2);
    }
  }
}
