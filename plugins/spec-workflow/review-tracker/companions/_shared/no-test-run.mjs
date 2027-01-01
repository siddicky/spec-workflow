#!/usr/bin/env node
// PreToolUse hook of every Claude lane, and of every clauth session (it reads no lane environment): the whole test suite is
// never run (operator rule, 2026-12-20: run only the test files the change touches). Refuses bare `run-all.sh`,
// `run-all.sh` or `node --test` with no test file, a directory, a glob or a missing path (each runs everything it
// discovers), and naming more than MAX_FILES test files, or at least MIN_SHARE_FILES files that are more than
// half of the test files in the directory they come from (the suite spelled out file by file). Explicit runs of a few
// named test files (`node --test path/to/a.test.mjs`, `zsh run-all.sh a.test.mjs`) are allowed. Shell redirections
// (`2>&1`, `> f`, `2>/dev/null`) are not files.
// vitest, jest, pytest, phpunit and pest: a bare run, a directory, a glob or a missing path is refused only in a repository
// with more than MAX_FILES test files; a test-name selector, a run of related tests, a listing and
// SPEC_RALPH_ALLOW_FULL_SUITE=1 are allowed.
import fs from "node:fs";
import os from "node:os";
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
const NODE_VALUE_FLAGS = new Set(["--import", "-r", "--require", "--test-name-pattern", "--test-skip-pattern", "--test-reporter", "--test-reporter-destination", "--test-shard", "--test-concurrency", "--test-timeout", "--test-isolation", "--test-coverage-include", "--test-coverage-exclude", "--test-global-setup", "--env-file", "--env-file-if-exists", "--inspect-port", "--max-old-space-size", "--conditions", "-C", "--input-type", "--loader", "--experimental-loader", "--test-coverage-lines", "--test-coverage-branches", "--test-coverage-functions"]);
// what runs a script given as its next word (`bash run-all.sh`), and what runs the command after it (`env X=1 run-all.sh`)
const SHELLS = /^(?:sh|bash|zsh|dash|ksh|source|\.)$/;
const WRAPPERS = /^(?:env|exec|time|nohup|command|nice|sudo|caffeinate|stdbuf|ionice|timeout|gtimeout|arch)$/;
// wrapper options that take the next word as their value (`env -u NAME`, `nice -n 5`, `caffeinate -w PID`, `timeout -s KILL`)
const WRAPPER_VALUE_OPTS = /^-(?:u|C|S|n|w|t|s|k|c|o|f)$|^--(?:signal|kill-after|unset|chdir|split-string|adjustment|user|group|format|output)$/;
// the script a segment runs: its first word past assignments and wrappers, or the script operand of a shell
// shell keywords that come before a command (`if x; then run-all.sh; fi` splits into `then run-all.sh`)
const KEYWORDS = /^(?:if|then|else|elif|do|while|until|!|\{)$/;
// shell options that take the next word as their value (`bash -o pipefail x`)
const SHELL_VALUE_OPTS = /^[-+][a-zA-Z]*[oO]$|^--(?:rcfile|init-file)$/;
function program(w) {
  const base = (x) => path.basename(x.replace(/^\(+|\)+$/g, ""));
  let k = 0;
  let inShell = false;
  for (; k < w.length; k++) {
    const x = w[k];
    if (/^\w+=/.test(x) || KEYWORDS.test(x)) continue;
    if (base(x) === "command" && /^-[vV]$/.test(w[k + 1] ?? "")) return null; // `command -v x` looks x up, runs nothing
    if (WRAPPERS.test(base(x))) {
      for (; k + 1 < w.length && w[k + 1].startsWith("-"); k++) if (!inShell && WRAPPER_VALUE_OPTS.test(w[k + 1])) k++;
      // timeout's duration comes before the command
      if (/timeout$/.test(base(x)) && /^\d/.test(w[k + 1] ?? "")) k++;
      continue;
    }
    if (SHELLS.test(base(x))) { inShell = true; continue; }
    if (x.startsWith("-") || (inShell && x.startsWith("+"))) { if (inShell && SHELL_VALUE_OPTS.test(x)) k++; continue; }
    break;
  }
  return k < w.length ? w[k].replace(/^\(+|\)+$/g, "") : null;
}
// the index of the word a segment executes, past assignments, keywords and wrappers with their options (w.length: none)
function launcher(w) {
  const base = (x) => path.basename(x.replace(/^\(+|\)+$/g, ""));
  let k = 0;
  for (; k < w.length; k++) {
    const x = w[k];
    if (/^\w+=/.test(x) || KEYWORDS.test(x)) continue;
    if (base(x) === "command" && /^-[vV]$/.test(w[k + 1] ?? "")) return w.length;
    if (WRAPPERS.test(base(x))) {
      for (; k + 1 < w.length && w[k + 1].startsWith("-"); k++) if (WRAPPER_VALUE_OPTS.test(w[k + 1])) k++;
      if (/timeout$/.test(base(x)) && /^\d/.test(w[k + 1] ?? "")) k++;
      continue;
    }
    break;
  }
  return k;
}
const NODE = /(^|\/)node(?:js)?(?:@\S*)?$/;
// the index of the Node executable a segment runs (`node`, `env X=1 node`, `npx node@22`, `npm exec node`), or -1
function nodeAt(w) {
  const k = launcher(w);
  const x = (w[k] ?? "").replace(/^\(+/, "");
  if (NODE.test(x)) return k;
  if (/^(?:npx|pnpx|bunx)$/.test(path.basename(x)) || (path.basename(x) === "npm" && w[k + 1] === "exec")) {
    let j = k + (path.basename(x) === "npm" ? 2 : 1);
    while (j < w.length && w[j].startsWith("-")) j++;
    if (NODE.test(w[j] ?? "")) return j;
  }
  return -1;
}
// `bash [options] -c '<command>'`, with the shell in executable position: the command string, or null
function shellString(w) {
  {
    const i = launcher(w);
    if (!SHELLS.test(path.basename((w[i] ?? "").replace(/^\(+/, "")))) return null;
    let c = false;
    for (let k = i + 1; k < w.length; k++) {
      const x = w[k];
      if (SHELL_VALUE_OPTS.test(x)) { k++; continue; }
      if (x === "--" || x === "-") continue;
      if (/^--[a-z][a-z-]*$/i.test(x)) continue; // --noprofile, --norc, --login
      if (/^[-+][a-z]+$/i.test(x)) { if (/^-[a-z]*c/i.test(x)) c = true; continue; }
      return c ? x : null;
    }
  }
  return null;
}
const TEST_FILE = /\.(test|spec)\.(m|c)?[jt]sx?$|^.+\/test-.+\.mjs$/;
export const MAX_FILES = 15;
// the share rule needs this many files from one directory, so a small directory's two or three files stay allowed
export const MIN_SHARE_FILES = 3;

// the test files in a directory (null when it cannot be read)
function testFilesIn(d) {
  try { return fs.readdirSync(d).filter((name) => TEST_FILE.test(path.join(d, name))).length; } catch { return null; }
}

// shell-like words: a quoted span stays one word (so a quoted --test-name-pattern value is not read as test files)
function words(segment, keepEmpty = false) {
  const out = [];
  // an unquoted redirection that touches the word before it starts a word of its own (`"x">out`, `--test>"$log"`); a
  // digit or `&` before it is the redirection's own (`2>&1`, `&>log`)
  segment = segment.replace(/"[^"]*"|'[^']*'|(?<=[^\s\d&<>])(?=[<>])/g, (q) => q || " ");
  // an unquoted backslash only escapes the next character (`run\-all.sh` is run-all.sh), so it is dropped like a quote
  // a word is its quoted and unquoted fragments together (`--test-name-pattern="a b"` is one word); a lone quote is dropped
  for (const m of segment.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"']+|["'])+/g)) {
    if (/"[^"]*"|'[^']*'/.test(m[0])) {
      out.push(m[0].replace(/"([^"]*)"|'([^']*)'|([^"']+)|["']/g, (_, a, b, c) => a ?? b ?? (c ?? "").replaceAll("`", "").replace(/\\(.)/g, "$1")).replace(/^\(+|\)+$/g, ""));
      continue;
    }
    m[3] = m[0];
    // a redirection that touches its word (`--test>log`, `run-all.sh>out`) is split off, so the hook sees both
    // a subshell's parentheses are not part of the word: `(node --test)` runs node
    // (a backslash with nothing after it is kept: `grep "a\|b"` split at the `|` leaves `a\`, not a word of its own)
    const bare = m[3].replaceAll(/["'`]/g, "").replace(/\\(.)/g, "$1").replace(/^\(+|\)+$/g, "");
    const split = /^(.*?[^\d<>&])((?:\d*|&)[<>].*)$/.exec(bare);
    out.push(...(split ? [split[1], split[2]] : [bare]));
  }
  return keepEmpty ? out : out.filter((w) => w !== "");
}

function withoutRedirections(all) {
  const w = [];
  for (let i = 0; i < all.length; i++) {
    const x = all[i];
    if (x.startsWith("#")) break; // a shell comment runs to the end of the line
    if (/^\d*(?:>>?|<)$/.test(x) || /^&>>?$/.test(x)) { i++; continue; } // `>`, `2>`, `<`: the target is the next word
    if (/^(?:\d*(?:>>?|<)|&>>?)/.test(x)) continue; // `2>&1`, `>out`, `2>/dev/null`, `&>log`
    w.push(x);
  }
  return w;
}

// The commands of a command line: split at unquoted, unescaped `||`, `&&`, `;`, a newline, `|`, `$(`, a backtick and a lone
// `&` (`true & x`, `sleep 1& x`; not the `&` of `2>&1`, `<&3` or `&>log`). Each segment keeps the separator after it, so it
// knows whether a command substitution follows. A separator inside quotes (`grep 'a|b'`, `-m 'x; y'`) splits nothing.
function splitCommands(command) {
  const out = [];
  let cur = "";
  let q = null;
  let docs = []; // delimiters of the heredocs started on this line, in order
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (q) {
      cur += ch;
      if (ch === "\\" && q === '"' && i + 1 < command.length) cur += command[++i];
      else if (ch === q) q = null;
      continue;
    }
    if (ch === "\\" && i + 1 < command.length) { cur += ch + command[++i]; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; }
    // an unquoted `#` that starts a word is a comment up to the end of the line: nothing in it is a command
    if (ch === "#" && /^$|\s$/.test(cur.slice(-1))) {
      const end = command.indexOf("\n", i);
      i = (end < 0 ? command.length : end) - 1;
      continue;
    }
    // a heredoc (`<<EOF`, `<<-'EOF'`; not `<<<`): its body is data, never commands, so it is skipped up to its delimiter
    const doc = /^<<(-?)\s*(["']?)([\w.-]+)\2/.exec(command.slice(i));
    if (doc && command[i + 2] !== "<") {
      docs.push(doc[3]);
      cur += doc[0];
      i += doc[0].length - 1;
      continue;
    }
    if (ch === "\n" && docs.length) {
      out.push({ segment: cur, sep: "\n" });
      cur = "";
      let at = i + 1;
      for (const delim of docs) {
        for (;;) {
          const end = command.indexOf("\n", at);
          const line = command.slice(at, end < 0 ? command.length : end);
          at = end < 0 ? command.length : end + 1;
          if (line.trim() === delim || end < 0) break;
        }
      }
      docs = [];
      i = at - 1;
      continue;
    }
    const two = command.slice(i, i + 2);
    let sep = null;
    if (two === "||" || two === "&&" || two === "$(") sep = two;
    else if (ch === ";" || ch === "\n" || ch === "|" || ch === "`") sep = ch;
    else if (ch === "&" && !/[<>&]/.test(command[i - 1] ?? "") && !/[>&]/.test(command[i + 1] ?? "")) sep = ch;
    if (sep) { out.push({ segment: cur, sep }); cur = ""; i += sep.length - 1; continue; }
    cur += ch;
  }
  out.push({ segment: cur, sep: null });
  out.unbalanced = q !== null;
  return out;
}

// The one fail-safe rule, instead of a case per spelling: a command the hook cannot read cleanly (a heredoc, a command
// substitution, a backtick, ANSI-C `$'...'` quoting, eval, an unbalanced quote) that mentions a test runner is refused.
// "Mentions" is a subset of what the sh prefilter sends to Node, so the prefilter never skips such a command.
const UNCLEAR = /<<|\$\(|`|\$'|[<>]\(|\beval\b/;
function resolveExistingFile(f, dir, extraDirs) {
  for (const base of [dir, ...extraDirs]) {
    const candidate = path.resolve(base, f);
    let stat;
    try { stat = fs.statSync(candidate); } catch { stat = null; }
    if (stat?.isFile()) return candidate;
  }
  return null;
}

function checkNamedTestFiles(runner, files, dir, extraDirs = [], emptyMsg = null) {
  if (!files.length) return emptyMsg ?? `${runner} with no test file runs the whole suite`;
  const resolved = [];
  for (const f of files) {
    const p = resolveExistingFile(f, dir, extraDirs);
    if (!p) return `${runner} names a directory, a glob or a missing path (${f})`;
    if (!TEST_FILE.test(p)) return `${runner} names a file that is not a test file (${f})`;
    resolved.push(p);
  }
  const named = new Set(resolved);
  if (named.size > MAX_FILES) return `${runner} names ${named.size} test files, more than ${MAX_FILES}`;
  const byDir = new Map();
  for (const f of named) byDir.set(path.dirname(f), (byDir.get(path.dirname(f)) ?? 0) + 1);
  for (const [d, n] of byDir) {
    const total = testFilesIn(d);
    if (n >= MIN_SHARE_FILES && total !== null && n * 2 > total) return `${runner} names ${n} of the ${total} test files in ${d}, more than half`;
  }
  return null;
}

const REACHABLE_TESTS = path.resolve(path.dirname(SELF), "../../bin/reachable-tests.mjs");
const ALLOW_FULL_SUITE = "SPEC_RALPH_ALLOW_FULL_SUITE";
const JS_RUNNER = {
  selectors: new Set(["-t", "--testNamePattern"]),
  values: new Set(["-c", "--config", "--root", "--rootDir", "--dir", "--project", "--reporter", "--outputFile", "--pool", "--maxWorkers", "-w", "--environment", "--env", "--testTimeout", "--shard"]),
};
const PHP_RUNNER = {
  selectors: new Set(["--filter"]),
  values: new Set(["-c", "--configuration", "--bootstrap", "--testsuite", "--coverage-clover", "--coverage-html", "--log-junit", "-d", "--group", "--exclude-group", "--order-by", "--cache-directory"]),
};
const RUNNERS = new Map([
  ["vitest", JS_RUNNER],
  ["jest", JS_RUNNER],
  ["pytest", {
    selectors: new Set(["-k"]),
    values: new Set(["-c", "-o", "-p", "-r", "--rootdir", "--confcutdir", "--basetemp", "--maxfail", "--cov", "--cov-config", "--cov-report", "-n", "--numprocesses", "--tb", "--durations", "-m", "-W", "--junitxml", "--junit-xml", "--ignore", "--deselect", "--timeout", "--dist", "--log-level", "--log-cli-level", "--color", "--import-mode"]),
  }],
  ["phpunit", PHP_RUNNER],
  ["pest", PHP_RUNNER],
]);
const INFO_FLAGS = new Set(["--version", "-V", "--help", "-h", "--listTests", "--collect-only", "--co"]);
const CHANGED_FLAGS = new Set(["--changed", "--onlyChanged"]);
const JS_ROOT_FLAGS = new Set(["--root", "--rootDir", "--dir"]);
const VITEST_RUN_COMMANDS = new Set(["run", "watch", "dev", "bench"]);

const PACKAGE_RUNNER = { values: new Set(["-p", "--package", "-c", "--call", "-w", "--workspace"]) };
const LAUNCHERS = new Map([
  ["node", { values: NODE_VALUE_FLAGS }],
  ["php", { values: new Set(["-d", "-c"]) }],
  ["python", { values: new Set(["-W", "-X"]), module: new Set(["-m"]), moduleOnly: true }],
  ["npx", PACKAGE_RUNNER],
  ["pnpx", PACKAGE_RUNNER],
  ["bunx", PACKAGE_RUNNER],
  ["npm", { values: new Set([...PACKAGE_RUNNER.values, "-C", "--prefix"]), commands: new Set(["exec", "x"]), commandRequired: true }],
  ["pnpm", { values: new Set(["-F", "--filter", "-C", "--dir", "--package", "-c", "--workspace-concurrency"]), cwd: new Set(["-C", "--dir"]), commands: new Set(["run", "exec", "dlx"]) }],
  ["yarn", { values: new Set(["--cwd", "-p", "--package"]), cwd: new Set(["--cwd"]), commands: new Set(["run", "dlx"]) }],
  ["bun", { values: new Set(["--cwd", "-F", "--filter", "--env-file", "-r", "--preload"]), cwd: new Set(["--cwd"]), commands: new Set(["run", "x"]) }],
  ["uv", { values: new Set(["--with", "--with-editable", "--with-requirements", "-w", "--extra", "--group", "--only-group", "--no-group", "--package", "-p", "--python", "--env-file", "--directory", "--project", "--index"]), cwd: new Set(["--directory"]), module: new Set(["-m", "--module"]), commands: new Set(["run"]), commandRequired: true }],
  ["poetry", { values: new Set(["-C", "--directory", "-P", "--project"]), cwd: new Set(["-C", "--directory"]), commands: new Set(["run"]), commandRequired: true }],
  ["pipenv", { values: new Set(["--python"]), commands: new Set(["run"]), commandRequired: true }],
]);

function executableName(word) {
  const name = path.basename(word.replace(/^\(+/, "")).replace(/@.*$/, "");
  if (name === "nodejs") return "node";
  return /^python\d[\d.]*$/.test(name) ? "python" : name;
}

function skipLauncherOptions(w, start, { values, cwd, module }, dir) {
  let i = start;
  for (; i < w.length && w[i].startsWith("-"); i++) {
    if (w[i] === "--") return { next: i + 1, dir, separated: true };
    if (module?.has(w[i])) return { next: i + 1, dir, isModule: true };
    const eq = w[i].indexOf("=");
    const flag = eq < 0 ? w[i] : w[i].slice(0, eq);
    const value = eq >= 0 ? w[i].slice(eq + 1) : values.has(flag) ? w[++i] : undefined;
    if (value && cwd?.has(flag)) dir = path.resolve(dir, value);
  }
  return { next: i, dir };
}

function runnerInvocation(w, dir) {
  const rest = w.slice(launcher(w));
  if (!rest.length) return null;
  const name = executableName(rest[0]);
  if (RUNNERS.has(name)) return { runner: name, args: rest.slice(1), dir };
  const spec = LAUNCHERS.get(name);
  if (!spec) return null;
  let at = skipLauncherOptions(rest, 1, spec, dir);
  if (spec.commands?.has(rest[at.next])) at = skipLauncherOptions(rest, at.next + 1, spec, at.dir);
  else if (spec.commandRequired) return null;
  if (spec.moduleOnly && !at.isModule) return null;
  const command = rest.slice(at.next);
  // npm takes the first `--` for itself: `npm exec jest -- -t name` runs `jest -t name`
  if (name === "npm" && !at.separated && command.includes("--")) command.splice(command.indexOf("--"), 1);
  return runnerInvocation(command, at.dir);
}

const JS_CODE = /\.[mc]?[jt]sx?$/;
const CODE_FILE = /\.(?:[mc]?[jt]sx?|py|go|rs|php)$/;
function isRunnerTestFile(relativePath) {
  const name = path.basename(relativePath);
  if (JS_CODE.test(name)) return /\.(?:test|spec)\./.test(name) || path.dirname(relativePath).split(path.sep).includes("__tests__");
  return /^test_.*\.py$|_test\.(?:py|go|rs)$|(?:Test|Spec)\.php$/.test(name);
}

function repositoryRoot(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
    if (d === path.dirname(d)) return path.resolve(dir);
  }
}

function directoryEntries(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

const NOT_SEARCHED = new Set(["node_modules", ".git", "vendor", ".venv", "dist", "build", ".spec-ralph"]);
function hasLargeSuite(root) {
  let count = 0;
  const pending = [root];
  while (pending.length) {
    const dir = pending.pop();
    for (const entry of directoryEntries(dir)) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!NOT_SEARCHED.has(entry.name)) pending.push(full);
      } else if (entry.isFile() && isRunnerTestFile(path.relative(root, full)) && ++count > MAX_FILES) return true;
    }
  }
  return false;
}

// the files and directories a runner's arguments name, or null when they select tests by name or relation, or run none
function runnerOperands(runner, args) {
  const spec = RUNNERS.get(runner);
  const isJs = spec === JS_RUNNER;
  const operands = [];
  const roots = [];
  let related = false;
  for (let i = 0; i < args.length; i++) {
    const x = args[i];
    if (x === "--") { operands.push(...args.slice(i + 1)); break; }
    if (!x.startsWith("-")) { operands.push(x); continue; }
    if (INFO_FLAGS.has(x)) return null;
    const eq = x.indexOf("=");
    const flag = eq < 0 ? x : x.slice(0, eq);
    let value = eq < 0 ? "" : x.slice(eq + 1);
    const takesNext = eq < 0 && (spec.selectors.has(flag) || spec.values.has(flag));
    if (takesNext && i + 1 < args.length && !args[i + 1].startsWith("-")) value = args[++i];
    if (spec.selectors.has(flag) && value.trim()) return null;
    if (isJs && CHANGED_FLAGS.has(flag)) return null;
    if (isJs && JS_ROOT_FLAGS.has(flag) && value) roots.push(value);
    if (runner === "jest" && flag === "--findRelatedTests") related = true;
  }
  const named = operands.filter((x) => x.trim());
  if (runner === "vitest" && named[0] === "related") {
    related = true;
    named.shift();
  } else if (runner === "vitest" && VITEST_RUN_COMMANDS.has(named[0])) named.shift();
  return related && named.length ? null : { named, roots };
}

function runnerBlockedReason(w, cwd, substitutes) {
  const invocation = runnerInvocation(w, cwd);
  if (!invocation) return null;
  const { runner, args, dir } = invocation;
  if (w.slice(0, w.length - args.length).includes(`${ALLOW_FULL_SUITE}=1`)) return null;
  const operands = runnerOperands(runner, substitutes ? [...args, "$(...)"] : args);
  if (!operands) return null;
  const root = repositoryRoot(dir);
  const advice = `list the test files your change reaches with \`node ${REACHABLE_TESTS}\``;
  if (!operands.named.length)
    return hasLargeSuite(root) ? `${runner} with no test file and no test-name selector runs the whole suite, more than ${MAX_FILES} test files; ${advice}` : null;

  const roots = operands.roots.map((r) => path.resolve(dir, r));
  const files = new Set();
  let broad = null;
  for (const operand of operands.named) {
    const file = runner === "pytest" ? operand.replace(/::.*$/s, "") : operand;
    const found = resolveExistingFile(file, dir, roots);
    if (found && CODE_FILE.test(found)) files.add(found);
    else broad ??= operand;
  }
  if (files.size > MAX_FILES) return `${runner} names ${files.size} test files, more than ${MAX_FILES}`;
  const namedByDir = Map.groupBy(files, (f) => path.dirname(f));
  for (const [d, named] of namedByDir) {
    const totalInDir = directoryEntries(d).filter((entry) => {
      const full = path.join(d, entry.name);
      return files.has(full) || (entry.isFile() && isRunnerTestFile(path.relative(root, full)));
    }).length;
    if (totalInDir >= MIN_SHARE_FILES && named.length * 2 > totalInDir) return `${runner} names ${named.length} of the ${totalInDir} test files in ${d}, more than half`;
  }
  if (broad !== null && hasLargeSuite(root)) return `${runner} names a directory, a glob or a missing path (${broad}); ${advice}`;
  return null;
}

function mentionsRunner(command) {
  const t = command.replace(/["'`\\]/g, "");
  return /\bnode(?:js)?\b.*--test\b/.test(t) || /run-all\.sh/.test(t);
}

// why `command` is refused, or null
export function blockedReason(command, cwd = process.cwd(), allowFullSuite = process.env[ALLOW_FULL_SUITE] === "1") {
  let dir = cwd;
  // a backslash before a newline continues the line: the two lines are one command
  command = command.replaceAll("\\\n", " ");
  const parts = splitCommands(command);
  if ((UNCLEAR.test(command) || parts.unbalanced) && mentionsRunner(command))
    return "a command the hook cannot read cleanly (a heredoc, a command substitution or unusual quoting) mentions a test runner";
  for (const part of parts) {
    const segment = part.segment.trim();
    // only `$(`, and not as a redirection's target (`> "$(mktemp)"`): backticks are everywhere in the prose of commit
    // messages and heredocs, which the hook also reads
    // (the redirection's target may start before the substitution: `> /tmp/test-$(date +%s).log`)
    const substitutes = part.sep === "$(" && !/[<>]\s*[^\s<>]*$/.test(part.segment);
    const cd = /^(?:\(\s*)?cd\s+(\S+)\s*\)?$/.exec(segment);
    if (cd) {
      // `cd ~/x` and `cd ~` are the home directory, as the shell reads them (a session's commands use them, a lane's rarely)
      if (cd[1] !== "-") dir = path.resolve(dir, cd[1].replaceAll(/^["']|["']$/g, "").replace(/^~(?=\/|$)/, os.homedir()));
      continue;
    }
    const w = withoutRedirections(words(segment));
    const prog = program(w) ?? "";
    // `bash -lc '<command>'`: the command string is checked by the same rules
    // `npx -c '<command>'`, `npm exec --call '<command>'`: the command string is checked like a shell's
    const k = launcher(w);
    const pm = /^(?:npx|pnpx|bunx|npm|pnpm)$/.test(path.basename(w[k] ?? "")) ? w.findIndex((x, i) => i > k && /^(?:-c|--call)$/.test(x)) : -1;
    const inner = pm >= 0 && w[pm + 1] !== undefined ? w[pm + 1] : shellString(w);
    if (inner !== null) {
      const why = blockedReason(inner, dir, allowFullSuite || w.slice(0, k).includes(`${ALLOW_FULL_SUITE}=1`));
      if (why) return why;
    }
    if (/(^|\/)run-all\.sh$/.test(prog)) {
      if (substitutes) return "run-all.sh takes its file list from a command substitution";
      const runIdx = w.findIndex((x, i) => i >= k && /(^|\/)run-all\.sh$/.test(x));
      const args = runIdx >= 0 ? w.slice(runIdx + 1).filter((x) => x !== "--").map((f) => f.replace(/\)+$/, "")) : [];
      const progDir = path.dirname(path.resolve(dir, prog));
      const why = checkNamedTestFiles("run-all.sh", args, dir, [progDir]);
      if (why) return why;
      continue;
    }
    const at = w.indexOf("--test");
    // `npx node@22 --test` runs a chosen Node version: the same runner
    // Node in executable position, or the word pair `node --test` behind any launcher the hook does not know
    // (`xargs node --test`, `nvm exec 22 node --test`): a pair is a run, never a search pattern (those are one quoted word)
    let nodeIdx = at < 0 ? -1 : nodeAt(w);
    // behind any launcher the hook does not know (`xargs node --test`, `nvm exec 22 node --test-reporter spec --test`),
    // a standalone node word anywhere before the test flag is a run
    if (at >= 0 && nodeIdx < 0) nodeIdx = w.slice(0, at).findIndex((x) => NODE.test(x));
    if (nodeIdx < 0 || nodeIdx >= at) {
      const why = allowFullSuite ? null : runnerBlockedReason(withoutRedirections(words(segment, true)), dir, substitutes);
      if (why) return why;
      continue;
    }
    // a command substitution among the runner's arguments can supply any list of files: it is never a named file
    if (substitutes) return "node --test takes its file list from a command substitution";
    const files = [];
    for (let i = at + 1; i < w.length; i++) {
      const x = w[i];
      if (x === "--") { files.push(...w.slice(i + 1).map((f) => f.replace(/\)+$/, ""))); break; }
      if (NODE_VALUE_FLAGS.has(x)) { i++; continue; }
      if (!x.startsWith("-")) files.push(x.replace(/\)+$/, ""));
    }
    const why = checkNamedTestFiles("node --test", files, dir, [], "node --test with no test file runs every test it discovers");
    if (why) return why;
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let event = {};
  try { event = JSON.parse(fs.readFileSync(0, "utf8")); } catch { event = {}; }
  if (event.tool_name === "Bash") {
    const why = blockedReason(String(event.tool_input?.command ?? ""), event.cwd || process.cwd());
    if (why) {
      process.stderr.write(`Blocked by the operator's rule: never run the whole test suite (${why}). Run only the test files your change touches. Do not work around this.\n`);
      process.exit(2);
    }
  }
}
