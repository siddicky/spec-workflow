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
function words(segment) {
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
  return out.filter((w) => w !== "");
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

function mentionsRunner(command) {
  const t = command.replace(/["'`\\]/g, "");
  return /\bnode(?:js)?\b.*--test\b/.test(t) || /run-all\.sh/.test(t);
}

function nodeTestBlockedReason(command, cwd) {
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
    const w = [];
    const all = words(segment);
    for (let i = 0; i < all.length; i++) {
      const x = all[i];
      if (x.startsWith("#")) break; // a shell comment runs to the end of the line
      if (/^\d*(?:>>?|<)$/.test(x) || /^&>>?$/.test(x)) { i++; continue; } // `>`, `2>`, `<`: the target is the next word
      if (/^(?:\d*(?:>>?|<)|&>>?)/.test(x)) continue; // `2>&1`, `>out`, `2>/dev/null`, `&>log`
      w.push(x);
    }
    const prog = program(w) ?? "";
    // `bash -lc '<command>'`: the command string is checked by the same rules
    // `npx -c '<command>'`, `npm exec --call '<command>'`: the command string is checked like a shell's
    const k = launcher(w);
    const pm = /^(?:npx|pnpx|bunx|npm|pnpm)$/.test(path.basename(w[k] ?? "")) ? w.findIndex((x, i) => i > k && /^(?:-c|--call)$/.test(x)) : -1;
    const inner = pm >= 0 && w[pm + 1] !== undefined ? w[pm + 1] : shellString(w);
    if (inner !== null) {
      const why = nodeTestBlockedReason(inner, dir);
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
    if (at < 0) continue;
    // `npx node@22 --test` runs a chosen Node version: the same runner
    // Node in executable position, or the word pair `node --test` behind any launcher the hook does not know
    // (`xargs node --test`, `nvm exec 22 node --test`): a pair is a run, never a search pattern (those are one quoted word)
    let nodeIdx = nodeAt(w);
    // behind any launcher the hook does not know (`xargs node --test`, `nvm exec 22 node --test-reporter spec --test`),
    // a standalone node word anywhere before the test flag is a run
    if (nodeIdx < 0) nodeIdx = w.slice(0, at).findIndex((x) => NODE.test(x));
    if (nodeIdx < 0 || nodeIdx >= at) continue;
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

const REACHABLE_TESTS = path.resolve(path.dirname(SELF), "../../bin/reachable-tests.mjs");
const ALLOW_FULL_SUITE = "SPEC_RALPH_ALLOW_FULL_SUITE";
const JS_RUNNER = {
  selectors: new Set(["-t", "--testNamePattern"]),
  values: new Set(["-c", "--config", "--root", "--rootDir", "--dir", "--project", "--reporter", "--reporters", "--outputFile", "--pool", "--maxWorkers", "-w", "--environment", "--env", "--testTimeout", "--shard"]),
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
const INFO_FLAGS = ["--version", "-V", "--help", "-h", "--listTests", "--collect-only", "--co"];
const CHANGED_FLAGS = ["--changed", "--onlyChanged"];
const RELATED_FLAG = "--findRelatedTests";
const SWITCHES = new Set([...INFO_FLAGS, ...CHANGED_FLAGS, RELATED_FLAG]);
const JS_ROOT_FLAGS = new Set(["--root", "--rootDir", "--dir"]);
const VITEST_RUN_COMMANDS = new Set(["run", "watch", "dev", "bench"]);

const CALL = new Set(["-c", "--call"]);
const PACKAGE_RUNNER = { packages: true, values: new Set(["-p", "--package", ...CALL, "-w", "--workspace"]), call: CALL };
const LAUNCHERS = new Map([
  ["node", { runsScript: true, values: NODE_VALUE_FLAGS, inlineSource: new Set(["-e", "--eval", "-p", "--print", "-pe"]) }],
  ["php", { runsScript: true, values: new Set(["-d", "-c"]), inlineSource: new Set(["-r", "--run"]) }],
  ["python", { values: new Set(["-W", "-X"]), module: /^-[bBdEiIOPqsSuvx]*m(.*)$/, moduleRequired: true }],
  ["npx", PACKAGE_RUNNER],
  ["pnpx", PACKAGE_RUNNER],
  ["bunx", PACKAGE_RUNNER],
  ["npm", { ...PACKAGE_RUNNER, values: new Set([...PACKAGE_RUNNER.values, "-C", "--prefix"]), commands: new Set(["exec", "x"]), commandRequired: true }],
  ["pnpm", { packages: true, values: new Set(["-F", "--filter", "-C", "--dir", "--package", ...CALL, "--workspace-concurrency"]), call: CALL, cwd: new Set(["-C", "--dir"]), commands: new Set(["run", "exec", "dlx"]) }],
  ["yarn", { packages: true, values: new Set(["--cwd", "-p", "--package"]), cwd: new Set(["--cwd"]), commands: new Set(["run", "dlx"]) }],
  ["bun", { packages: true, values: new Set(["--cwd", "-F", "--filter", "--env-file", "-r", "--preload"]), cwd: new Set(["--cwd"]), commands: new Set(["run", "x"]) }],
  ["uv", { values: new Set(["--with", "--with-editable", "--with-requirements", "-w", "--extra", "--group", "--only-group", "--no-group", "--package", "-p", "--python", "--env-file", "--directory", "--project", "--index"]), cwd: new Set(["--directory"]), module: /^(?:-m|--module=?)(.*)$/, commands: new Set(["run"]), commandRequired: true }],
  ["poetry", { values: new Set(["-C", "--directory", "-P", "--project"]), cwd: new Set(["-C", "--directory"]), commands: new Set(["run"]), commandRequired: true }],
  ["pipenv", { values: new Set(["--python"]), commands: new Set(["run"]), commandRequired: true }],
]);

// the arguments the shell passes for a segment of splitCommands: quoted text is literal, an unquoted `~` that starts a word is
// the home directory, redirections are left out
function shellArguments(segment) {
  const out = [];
  let isRedirectionTarget = false;
  for (const [, word] of segment.matchAll(/(?:\d+|&)?[<>]+[&|]?|((?:"(?:\\[^]|[^"\\])*"|'[^']*'|\\[^]|[^\s()<>&"'\\])+)/g)) {
    if (word !== undefined && !isRedirectionTarget)
      out.push(word.replace(/^~(?=\/|$)|"((?:\\[^]|[^"\\])*)"|'([^']*)'|\\([^])/g, (_, double, single, escaped) => double?.replace(/\\(["\\$`])/g, "$1") ?? single ?? escaped ?? os.homedir()));
    isRedirectionTarget = word === undefined;
  }
  return out;
}

const splitFlag = (word) => /^([^=]+)(?:=([^]*))?$/.exec(word).slice(1);

function afterLauncherOptions(words, spec, dir) {
  for (let i = 0; ; i++) {
    const x = words[i] ?? "";
    if (x === "--") return { command: words.slice(i + 1), dir, separated: true };
    if (!x.startsWith("-")) return { command: words.slice(i), dir };
    const module = spec.module?.exec(x);
    if (module) return { command: [...(module[1] ? [module[1]] : []), ...words.slice(i + 1)], dir, isModule: true };
    const [flag, attached] = splitFlag(x);
    if (spec.inlineSource?.has(flag)) return { command: [], dir };
    const value = attached ?? (spec.values.has(flag) ? words[++i] : undefined);
    if (spec.call?.has(flag)) return { script: [value, ...words.slice(i + 1)].join(" "), dir };
    if (value && spec.cwd?.has(flag)) dir = beneath(dir, value);
  }
}

// what a simple command executes: a runner with its arguments, a shell script (`bash -c`, `npx --call`), or null
function runnerInvocation(words, dir, fromPackage = false) {
  const script = shellString(words);
  if (script !== null) return { script, dir };
  const [executable = "", ...args] = words.slice(launcher(words));
  const name = path.basename(fromPackage ? executable.replace(/^([^/@]+)@[^/]*$/, "$1") : executable);
  if (RUNNERS.has(name)) return { runner: name, args, dir };
  const spec = LAUNCHERS.get(name.replace(/^python[\d.]+$/, "python").replace(/^nodejs$/, "node"));
  if (!spec) return null;
  let at = afterLauncherOptions(args, spec, dir);
  if (spec.commands?.has(at.command?.[0])) at = afterLauncherOptions(at.command.slice(1), spec, at.dir);
  else if (at.command && spec.commandRequired) return null;
  if (!at.command) return at;
  if (spec.moduleRequired && !at.isModule) return null;
  const { command } = at;
  // npm takes the first `--` for itself: `npm exec jest -- -t name` runs `jest -t name`
  if (name === "npm" && !at.separated && command.includes("--")) command.splice(command.indexOf("--"), 1);
  if (!spec.runsScript && !at.isModule) return runnerInvocation(command, at.dir, spec.packages);
  const runner = path.basename(command[0] ?? "");
  return RUNNERS.has(runner) ? { runner, args: command.slice(1), dir: at.dir } : null;
}

const JS_CODE = /\.[mc]?[jt]sx?$/;
const CODE_FILE = /\.(?:[mc]?[jt]sx?|py|go|rs|php)$/;
const FIXTURE_DIR = /^(?:fixtures?|__fixtures__)$/;
function isRunnerTestFile(relativePath) {
  const name = path.basename(relativePath);
  const dirs = path.dirname(relativePath).split(path.sep);
  if (dirs.some((dir) => FIXTURE_DIR.test(dir))) return false;
  if (JS_CODE.test(name)) return /\.(?:test|spec)\./.test(name) || dirs.includes("__tests__");
  return /^test_.*\.py$|_test\.(?:py|go|rs)$|(?:Test|Spec)\.php$/.test(name);
}

function enclosingRepository(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (directoryEntries(d).some((entry) => entry.name === ".git")) return d;
    if (d === path.dirname(d)) return null;
  }
}
const repositoryRoot = (dir) => enclosingRepository(dir) ?? path.resolve(dir);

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

const MAX_LINKS = 40;
const isWithin = (root, target) => path.relative(root, target).split(path.sep)[0] !== "..";
// joins without collapsing `..`: after a symlink it names the parent of the link's target
const beneath = (base, target) => (path.isAbsolute(target) ? target : `${base}${path.sep}${target}`);

// `target` with its symlinks resolved in the order of the file system, or null when it leaves `root`; nothing outside `root` is read
function insideWorktree(root, target) {
  const pending = target.split(path.sep);
  let current = path.sep;
  let links = 0;
  while (pending.length) {
    current = path.join(current, pending.shift());
    if (isWithin(current, root)) continue;
    if (!isWithin(root, current)) return null;
    let link;
    try { link = fs.readlinkSync(current); } catch { continue; }
    if (++links > MAX_LINKS) return null;
    pending.unshift(...link.split(path.sep));
    current = path.isAbsolute(link) ? path.sep : path.dirname(current);
  }
  return isWithin(root, current) ? current : null;
}

// whether a symlink on the path `target` leads out of the repository that holds the link; nothing behind such a link is read
function leavesRepositoryByLink(target) {
  const pending = target.split(path.sep);
  let current = path.sep;
  let links = 0;
  while (pending.length) {
    const next = path.join(current, pending.shift());
    let link;
    try { link = fs.readlinkSync(next); } catch { current = next; continue; }
    const holder = enclosingRepository(current);
    if (++links > MAX_LINKS || (holder && !insideWorktree(holder, next))) return true;
    pending.unshift(...link.split(path.sep));
    if (path.isAbsolute(link)) current = path.sep;
  }
  return false;
}

// the repository that holds `dir`, or `root` when a symlink on the way leads out of the repository that holds the link
const repositoryOf = (dir, root) => ([dir, path.resolve(dir)].some(leavesRepositoryByLink) ? root : repositoryRoot(dir));

function codeFileInside(root, file, bases) {
  for (const base of bases) {
    const found = insideWorktree(root, beneath(base, file));
    if (found && CODE_FILE.test(found) && fs.statSync(found, { throwIfNoEntry: false })?.isFile()) return found;
  }
  return null;
}

// the files and directories a runner's arguments name, or null when they select tests by name or relation, or run none
function runnerOperands(runner, args) {
  const spec = RUNNERS.get(runner);
  const isJs = spec === JS_RUNNER;
  const operands = [];
  const roots = [];
  const enabled = new Map();
  let selector = "";
  for (let i = 0; i < args.length; i++) {
    const x = args[i];
    if (x === "--") { operands.push(...args.slice(i + 1)); break; }
    if (!x.startsWith("-")) { operands.push(x); continue; }
    const [flag, attached] = splitFlag(x);
    const option = flag.replace(/^--no-/, "--");
    if (SWITCHES.has(option)) {
      const value = attached ?? (/^(?:true|false)$/.test(args[i + 1]) ? args[++i] : "true");
      const namesRevision = option === "--changed" && !/^(?:false)?$/.test(value);
      enabled.set(option, option === flag && (value === "true" || namesRevision));
      continue;
    }
    const isSelector = spec.selectors.has(flag);
    const takesNext = attached === undefined && (isSelector || spec.values.has(flag)) && args[i + 1]?.startsWith("-") === false;
    const value = takesNext ? args[++i] : attached ?? "";
    if (isSelector) selector = value;
    if (isJs && JS_ROOT_FLAGS.has(flag) && value) roots.push(value);
  }
  const isEnabled = (option) => enabled.get(option);
  if (selector.trim() || INFO_FLAGS.some(isEnabled) || (isJs && CHANGED_FLAGS.some(isEnabled))) return null;
  const named = operands.filter((x) => x.trim());
  let related = runner === "jest" && isEnabled(RELATED_FLAG);
  if (runner === "vitest" && named[0] === "related") {
    related = true;
    named.shift();
  } else if (runner === "vitest" && VITEST_RUN_COMMANDS.has(named[0])) named.shift();
  return related && named.length ? null : { named, roots };
}

function wholeSuiteReason({ runner, args, dir }, root) {
  const operands = runnerOperands(runner, args);
  if (!operands) return null;
  const advice = `list the test files your change reaches with \`node ${shq(REACHABLE_TESTS)} --repo ${shq(root)}\``;
  if (!operands.named.length)
    return hasLargeSuite(root) ? `${runner} with no test file and no test-name selector runs the whole suite, more than ${MAX_FILES} test files; ${advice}` : null;

  const bases = [dir, ...operands.roots.map((r) => beneath(dir, r))];
  const files = new Set();
  let broad = null;
  for (const operand of operands.named) {
    const file = runner === "pytest" ? operand.replace(/::.*$/s, "") : operand;
    const found = codeFileInside(root, file, bases);
    if (found) files.add(found);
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
  if (broad !== null && hasLargeSuite(root)) return `${runner} names a directory, a glob, or a path that is missing or outside the worktree (${broad}); ${advice}`;
  return null;
}

function runnerSuiteBlockedReason(command, cwd, worktree, overridden) {
  let dir = cwd;
  let root = worktree;
  const joinedLines = command.replace(/\\([^])/g, (pair, next) => (next === "\n" ? "" : pair));
  for (const { segment, sep } of splitCommands(joinedLines)) {
    const words = shellArguments(sep === "$(" ? `${segment}$SUBSTITUTION` : segment);
    const start = launcher(words);
    if (words[start] === "cd") {
      const target = words.slice(start + 1).find((x) => !/^-./.test(x)) ?? os.homedir();
      if (target === "-" || target.includes("$")) continue;
      dir = path.resolve(dir, target);
      root = repositoryOf(dir, root);
      continue;
    }
    const invocation = runnerInvocation(words, dir);
    if (!invocation) continue;
    const assignment = words.slice(0, start).findLast((x) => x.startsWith(`${ALLOW_FULL_SUITE}=`));
    const allowed = assignment ? assignment === `${ALLOW_FULL_SUITE}=1` : overridden;
    const launcherFolder = invocation.dir.startsWith(dir) ? invocation.dir.slice(dir.length) : invocation.dir;
    const namedRoot = launcherFolder && !launcherFolder.includes("$") ? repositoryOf(invocation.dir, root) : root;
    const startRoot = namedRoot !== root && fs.existsSync(invocation.dir) ? namedRoot : root;
    const startDir = startRoot === root ? invocation.dir : path.resolve(invocation.dir);
    let why = null;
    if (invocation.script !== undefined) why = runnerSuiteBlockedReason(invocation.script, startDir, startRoot, allowed);
    else if (!allowed) why = wholeSuiteReason({ ...invocation, dir: startDir }, startRoot);
    if (why) return why;
  }
  return null;
}

// why `command` is refused, or null
export function blockedReason(command, cwd = process.cwd()) {
  const why = nodeTestBlockedReason(command, cwd);
  if (why || process.env[ALLOW_FULL_SUITE] === "1") return why;
  return runnerSuiteBlockedReason(command, cwd, repositoryRoot(cwd), false);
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
