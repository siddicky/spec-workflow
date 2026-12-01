#!/usr/bin/env node
// expect-tests <test file> <pin id>... — the pin wrapper every AC check of a plan runs its test file through.
//
// It runs `node --test --test-reporter=tap --test-name-pattern=^(<id> |<id> ...)` on the file (from the repo root, with the scrubbed
// child environment of helpers/node-report.mjs) and reads every TAP entry at any nesting depth: its `ok`/`not ok` line, its SKIP or
// TODO directive and the `type:` field ('test' or 'suite') of its YAML block. An entry belongs to a pin when its name starts with
// "<id> ". The run passes only when the child exits 0, no entry is `not ok`, every listed id has exactly one belonging entry of type
// 'test', that entry is `ok` with no directive, and no belonging entry (test or suite) is `not ok` or carries a directive. A suite
// named after a pin never counts by itself.
//
// In every outcome it first relays the child's TAP stdout unchanged, then prints one summary line:
//   expect-tests: <file>: <passed ids> passed[; missing or failing: <ids>]
// Exit: 0 every pin passed, 1 otherwise, 2 usage error (no file or no ids).
import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv } from "./node-report.mjs";

// <repo>/plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const namePattern = (ids) => `^(${ids.map((id) => `${escapeRegex(id)} `).join("|")})`;

// TAP name text -> the test's name and its directive. Node escapes "#" and "\" in a name ("\#", "\\"); only an unescaped
// " # SKIP" or " # TODO" is a directive.
function splitDirective(rest) {
  let name = "";
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i];
    if (c === "\\" && i + 1 < rest.length) { name += rest[i + 1]; i++; continue; }
    if (c === "#") {
      const m = /^#\s*(SKIP|TODO)\b/i.exec(rest.slice(i));
      // the reporter writes exactly one space between the name and "#"; only that separator is dropped, so a name that ends in
      // a space (such as "<id> ") keeps it and still belongs to its pin
      return { name: name.endsWith(" ") ? name.slice(0, -1) : name, directive: m ? m[1].toUpperCase() : "OTHER" };
    }
    name += c;
  }
  return { name, directive: null };
}

// every `ok`/`not ok` entry of a TAP report, at any depth -> [{ok, name, directive, type}]
export function parseTap(text) {
  const lines = String(text).split(/\r?\n/);
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(not ok|ok)\s+\d+(?:\s+-\s?(.*))?$/.exec(lines[i]);
    if (!m) continue;
    const indent = m[1].length;
    const { name, directive } = splitDirective(m[3] ?? "");
    let type = null;
    // the YAML block right after the line: "<indent+2>---" ... "<indent+2>..."
    if (i + 1 < lines.length && new RegExp(`^\\s{${indent + 2}}---\\s*$`).test(lines[i + 1])) {
      for (let j = i + 2; j < lines.length; j++) {
        if (new RegExp(`^\\s{${indent + 2}}\\.\\.\\.\\s*$`).test(lines[j])) break;
        const t = new RegExp(`^\\s{${indent + 2}}type:\\s*'?(test|suite)'?\\s*$`).exec(lines[j]);
        if (t) type = t[1];
      }
    }
    entries.push({ ok: m[2] === "ok", name, directive, type });
  }
  return entries;
}

// the verdict for each pin id -> { passed: [ids], failing: [ids], ok }
export function judge(entries, ids, childStatus) {
  const passed = [];
  const failing = [];
  for (const id of ids) {
    const mine = entries.filter((e) => e.name.startsWith(`${id} `));
    const tests = mine.filter((e) => e.type === "test");
    const bad = mine.some((e) => !e.ok || e.directive);
    if (!bad && tests.length === 1 && tests[0].ok && !tests[0].directive) passed.push(id);
    else failing.push(id);
  }
  const anyNotOk = entries.some((e) => !e.ok);
  return { passed, failing, ok: childStatus === 0 && !anyNotOk && failing.length === 0 };
}

export function expectTests({ argv, stdout, stderr, env = process.env, cwd = process.cwd() }) {
  const [file, ...ids] = argv;
  if (!file || ids.length === 0) {
    stderr.write("usage: expect-tests.mjs <test file> <pin id>...\n");
    return 2;
  }
  const abs = path.resolve(cwd, file);
  const run = cp.spawnSync(process.execPath, ["--test", "--test-reporter=tap", `--test-name-pattern=${namePattern(ids)}`, abs], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: childEnv({}, env),
    maxBuffer: 256 * 1024 * 1024,
  });
  const tap = run.stdout ?? "";
  stdout.write(tap);
  if (run.stderr) stderr.write(run.stderr);
  if (run.error) stderr.write(`expect-tests: ${run.error.message}\n`);
  const verdict = judge(parseTap(tap), ids, run.status);
  const missing = verdict.failing.length ? `; missing or failing: ${verdict.failing.join(" ")}` : "";
  const childNote = verdict.ok || verdict.failing.length ? "" : `; the run itself failed (exit ${run.status ?? run.signal})`;
  stdout.write(`${tap && !tap.endsWith("\n") ? "\n" : ""}expect-tests: ${file}: ${verdict.passed.join(" ") || "(none)"} passed${missing}${childNote}\n`);
  return verdict.ok ? 0 : 1;
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  process.exitCode = expectTests({ argv: process.argv.slice(2), stdout: process.stdout, stderr: process.stderr });
}
