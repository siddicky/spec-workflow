// A1 (an absence check relative to base): the ordinary suite needs no Rust toolchain and no native add-on. AC-9 runs this file with
// golden-fixtures.test.mjs. Pins:
//   P-9.1  every package of test/package-lock.json is vendored under test/node_modules at its locked version, and fast-check resolves
//          from inside R/test/node_modules with NODE_PATH unset
//   P-9.2  neither package.json declares a Rust, napi, neon or like package; every line of the scanned files that mentions one of the
//          absent tools also appears in the 4c6a4fb listing (R-golden's rust-mentions-base.txt, read only); every spawn/exec call whose
//          command is not a string literal is in the frozen list below; a negative fixture adding a mention, or changing one command
//          expression, fails
//   P-9.3  in *.test.mjs files and test/helpers/*.mjs a string that merely holds parser fixture data (a runner's `<tool> test` output) is
//          not a mention, while a test that spawns one of the tools fails
// The words come from the golden test's own constant (MENTION_WORDS), so this file names the tools once, in its declared list, which is used
// only for `command -v` lookups that must fail. test/ordinary-suite.sh keeps its own list under the same rule.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { childEnv, execGuard } from "./helpers/node-report.mjs";

const ABSENT_TOOLS = ["cargo", "rustc", "ephyra"];

const HERE = path.dirname(fileURLToPath(import.meta.url));
const R = path.resolve(HERE, "..");
const REPO = path.resolve(R, "..", "..", "..");
const RT = "plugins/spec-workflow/review-tracker";
const SELF = `${RT}/test/no-rust-dependency.test.mjs`;
const DRIVER = `${RT}/test/ordinary-suite.sh`;
const SYSTEM_PATH = "/usr/bin:/bin";
const LIBRARY = ["fast", "check"].join("-"); // the property library, named at run time so no static import pattern appears in this file

const goldenSource = fs.readFileSync(path.join(HERE, "golden-fixtures.test.mjs"), "utf8");
const MENTION_WORDS = JSON.parse(/const MENTION_WORDS = (\[[^\]]*\]);/.exec(goldenSource)[1]);
const WORD = new RegExp(`\\b(?:${MENTION_WORDS.join("|")})\\b`, "i");
const FORBIDDEN_PACKAGE_WORDS = [...MENTION_WORDS, "rust", "napi", "neon"];
const BASE_LISTING = fs.readFileSync(path.join(HERE, "fixtures", "rust-mentions-base.txt"), "utf8").split("\n").filter(Boolean);
// The integrated preflight base adds this exact lockfile matcher. It does not run a tool.
const PREFLIGHT_LOCKFILE_MENTION = fs.readFileSync(path.join(HERE, "fixtures", "preflight-lockfile-mention.txt"), "utf8").trimEnd();

// ---- what is scanned
const SCANNED_EXTENSIONS = [".sh", ".zsh", ".mjs", ".js"];
function walk(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}
// the scanned files on disk: { path (relative to the repository root), text }
function scannedFiles() {
  const roots = [path.join(R, "test"), path.join(R, "bin"), path.join(R, "server")];
  const skills = path.join(REPO, "plugins", "spec-workflow", "skills");
  for (const s of fs.existsSync(skills) ? fs.readdirSync(skills) : []) roots.push(path.join(skills, s, "scripts"));
  const files = [];
  for (const root of roots) {
    for (const abs of walk(root)) {
      const rel = path.relative(REPO, abs).split(path.sep).join("/");
      if (rel.startsWith(`${RT}/companions/`)) continue;
      const bytes = fs.readFileSync(abs);
      if (bytes.includes(0)) continue;
      const text = bytes.toString("utf8");
      const executable = (fs.statSync(abs).mode & 0o111) !== 0;
      if (SCANNED_EXTENSIONS.some((x) => rel.endsWith(x)) || executable || text.startsWith("#!")) files.push({ path: rel, text });
    }
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}

// ---- JavaScript: a code-only view and the child_process call sites
// maskJs returns `src` with its length and line breaks, comments and the contents of strings, templates (outside ${ }) and regex literals blanked
export function maskJs(src) {
  const out = src.split("");
  const blank = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== "\n") out[k] = " "; };
  const stack = []; // the open ${ } of templates: the brace depth inside each
  let i = 0, prev = "";
  const REGEX_AFTER = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);
  const template = (from) => {
    let j = from;
    while (j < src.length) {
      if (src[j] === "\\") j += 2;
      else if (src[j] === "`") { blank(from, j); return { end: j + 1, open: false }; }
      else if (src[j] === "$" && src[j + 1] === "{") { blank(from, j); return { end: j + 2, open: true }; }
      else j++;
    }
    blank(from, src.length);
    return { end: src.length, open: false };
  };
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") { let j = src.indexOf("\n", i); if (j < 0) j = src.length; blank(i, j); i = j; continue; }
    if (c === "/" && d === "*") { let j = src.indexOf("*/", i + 2); j = j < 0 ? src.length : j + 2; blank(i, j); i = j; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      blank(i + 1, j); i = j + 1; prev = c; continue;
    }
    if (c === "`") { const r = template(i + 1); if (r.open) stack.push(0); i = r.end; prev = "`"; continue; }
    if (c === "{" && stack.length) { stack[stack.length - 1]++; i++; prev = c; continue; }
    if (c === "}" && stack.length) {
      if (stack[stack.length - 1] === 0) { stack.pop(); const r = template(i + 1); if (r.open) stack.push(0); i = r.end; prev = "`"; continue; }
      stack[stack.length - 1]--; i++; prev = c; continue;
    }
    if (c === "/") {
      const keyword = /(?:^|[^\w$.])(?:return|typeof|case|do|else|in|of|void|delete|throw|new|yield|await)\s*$/.test(src.slice(Math.max(0, i - 12), i));
      if (REGEX_AFTER.has(prev) || keyword) {
        let j = i + 1, inClass = false;
        while (j < src.length && src[j] !== "\n") {
          if (src[j] === "\\") j++;
          else if (src[j] === "[") inClass = true;
          else if (src[j] === "]") inClass = false;
          else if (src[j] === "/" && !inClass) break;
          j++;
        }
        blank(i + 1, j); i = j + 1; prev = "/"; continue;
      }
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out.join("");
}

const CALLS = new Set(["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync"]);
const MODULE = String.raw`["'](?:node:)?child_process["']`;
// what a file binds from child_process: `bare` maps a local name to the function it is (import { spawnSync as run } makes run -> spawnSync),
// `spaces` holds the names bound to the whole module (import cp from, import * as cp from, const cp = require(...))
function childProcessBindings(src) {
  const bare = new Map(), spaces = new Set();
  const names = (list) => {
    for (const part of list.split(",")) {
      const m = /^\s*([\w$]+)\s*(?:(?:as|:)\s*([\w$]+))?\s*$/.exec(part);
      if (m && CALLS.has(m[1])) bare.set(m[2] ?? m[1], m[1]);
    }
  };
  for (const m of src.matchAll(new RegExp(String.raw`import\s*\{([^}]*)\}\s*from\s*${MODULE}`, "g"))) names(m[1]);
  for (const m of src.matchAll(new RegExp(String.raw`import\s+(?:\*\s+as\s+)?([\w$]+)\s*from\s*${MODULE}`, "g"))) spaces.add(m[1]);
  for (const m of src.matchAll(new RegExp(String.raw`(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:await\s+)?(?:require|import)\(\s*${MODULE}\s*\)`, "g"))) names(m[1]);
  for (const m of src.matchAll(new RegExp(String.raw`(?:const|let|var)\s+([\w$]+)\s*=\s*(?:await\s+)?(?:require|import)\(\s*${MODULE}\s*\)`, "g"))) spaces.add(m[1]);
  return { bare, spaces };
}
// every call of a child_process spawn/exec function in `src`: { call, line, expr, rest } with expr the source text of the first
// argument and rest the text of the arguments after it
export function callSites(src) {
  const { bare, spaces } = childProcessBindings(src);
  if (!bare.size && !spaces.size) return [];
  const code = maskJs(src), sites = [];
  for (const m of code.matchAll(/(?<![\w$])(?:([\w$]+)\s*\.\s*)?([\w$]+)\s*\(/g)) {
    const [, obj, name] = m;
    let call = null;
    if (obj) { if (spaces.has(obj) && CALLS.has(name)) call = name; }
    else if (bare.has(name) && !/(?:\.|\bfunction\s*\*?)\s*$/.test(code.slice(Math.max(0, m.index - 14), m.index))) call = bare.get(name);
    if (!call) continue;
    const start = m.index + m[0].length;
    let depth = 0, comma = -1, j = start;
    for (; j < code.length; j++) {
      const ch = code[j];
      if ("([{".includes(ch)) depth++;
      else if (")]}".includes(ch)) { if (depth === 0) break; depth--; }
      else if (ch === "," && depth === 0 && comma < 0) comma = j;
    }
    const first = comma < 0 ? j : comma;
    sites.push({ call, line: src.slice(0, m.index).split("\n").length, expr: src.slice(start, first).trim().replace(/\s+/g, " "), rest: comma < 0 ? "" : src.slice(comma + 1, j) });
  }
  return sites;
}
// the value of a string literal (a template literal counts only without ${ }), or null for any other expression
export function literalValue(expr) {
  const m = /^(["'`])((?:[^\\]|\\.)*?)\1$/s.exec(expr);
  if (!m || (m[1] === "`" && /\$\{/.test(m[2]))) return null;
  if (m[1] !== "`" && new RegExp(`(?<!\\\\)${m[1]}`).test(m[2])) return null;
  return m[2].replace(/\\(.)/g, "$1");
}

// ---- P-9.2: the mentions
const isTestFile = (p) => p.startsWith(`${RT}/test/`) && (p.endsWith(".test.mjs") || /^plugins\/spec-workflow\/review-tracker\/test\/helpers\/[^/]+\.mjs$/.test(p));
const isSpecial = (p) => p === SELF || p === DRIVER;
const mentionLines = (f) => f.text.split("\n").map((line) => line.replace(/\r$/, "")).filter((line) => WORD.test(line)).map((line) => `${f.path}\t${line}`);
const firstWord = (s) => /^\s*(?:\S*\/)?([^\s/]+)/.exec(s)?.[1] ?? "";

// a test file or helper: a mention counts only as the command of a spawn/exec call (the literal first argument, or the start of an
// sh -c / zsh -c string). Returns the problems.
function spawnedToolProblems(f) {
  const problems = [];
  for (const s of callSites(f.text)) {
    const value = literalValue(s.expr);
    if (value === null) continue;
    let word = s.call === "exec" || s.call === "execSync" ? firstWord(value) : path.basename(value);
    if (/^(?:sh|bash|zsh)$/.test(word)) {
      const shell = /^\s*\[\s*(["'`])-c\1\s*,\s*(["'`])((?:[^\\]|\\.)*?)\2/s.exec(s.rest);
      if (shell) word = firstWord(shell[3]);
    }
    if (WORD.test(word)) problems.push(`${f.path}:${s.line}: ${s.call}(${s.expr}) runs ${word}`);
  }
  return problems;
}

// the two files that must name the tools to check their absence: each mention sits on the single declared list, and the list is used
// only in `command -v` / `which` lookups (read from the code, not from comments or strings)
const LIST_NAME = { [SELF]: "ABSENT" + "_TOOLS", [DRIVER]: "absent" + "_tools" };
function absentListProblems(f) {
  const name = LIST_NAME[f.path];
  const decl = f.path === SELF ? new RegExp(`^\\s*const ${name}\\s*=\\s*\\[[^\\]]*\\];\\s*$`) : new RegExp(`^\\s*${name}=\\([^)]*\\)\\s*$`);
  const lines = f.text.split("\n").map((l) => l.replace(/\r$/, ""));
  const code = f.path === SELF ? maskJs(f.text).split("\n") : lines.map((l) => (/^\s*#/.test(l) ? "" : l));
  const problems = [];
  const decls = lines.filter((l) => decl.test(l));
  if (decls.length !== 1) problems.push(`${f.path}: expected one declaration of ${name}, found ${decls.length}`);
  lines.forEach((l, i) => {
    if (WORD.test(l) && !decl.test(l)) problems.push(`${f.path}:${i + 1}: a mention outside the ${name} list: ${l.trim()}`);
    if (code[i].includes(name) && !decl.test(l) && !/command -v|\bwhich\b|commandV\(/.test(code[i])) problems.push(`${f.path}:${i + 1}: ${name} used for something other than a lookup: ${l.trim()}`);
  });
  if (decls[0] && f.path === SELF && !MENTION_WORDS.every((w) => new RegExp(`\\b${w}\\b`).test(decls[0]))) problems.push(`${f.path}: ${name} does not list every tool of the golden scan`);
  return problems;
}

// the problems of a file set against the base listing
export function mentionProblems(files, baseListing = BASE_LISTING) {
  const problems = [];
  const base = new Set([...baseListing, PREFLIGHT_LOCKFILE_MENTION]);
  for (const f of files) {
    if (isSpecial(f.path)) problems.push(...absentListProblems(f));
    else if (isTestFile(f.path)) problems.push(...spawnedToolProblems(f));
    else for (const line of mentionLines(f)) if (!base.has(line)) problems.push(`${line.replace("\t", ": ")} is not in the 4c6a4fb listing`);
  }
  return problems;
}

// ---- P-9.2: the non-literal spawn/exec call sites
// A spawn/exec call whose command is not a string literal runs what the expression names. This list is every such site of the base
// reading plus the later steps', by file, the source text of the command expression and what it runs; a new site, a site whose expression
// changed, or an entry no site matches any more fails until this list is updated. `process.execPath` is the running Node binary, which
// is what every test child is: it cannot name any of the absent tools, so it is allowed wherever it stands (RUNNING_NODE).
const RUNNING_NODE = "process.execPath";
const FROZEN_SITES = [
  { file: `${RT}/bin/check-delta.mjs`, expression: "tool", sites: 1, note: "the optional toolchain metadata probe: each of the fixed tool list (node, npm, python3, go and one more) run with its version flag on the run's path_env; a missing tool is recorded as null" },
  { file: `${RT}/bin/lane-iter.mjs`, expression: "cmd", sites: 1, note: "runGroup: a check, setup or executor command of a lane iteration, run in its own process group in the lane worktree" },
  { file: `${RT}/server/env-preflight.mjs`, expression: "file", sites: 1, note: "the approved recipe's own tools (setup, build and start commands of the environment recipe), started detached in the build's worktree" },
  { file: `${RT}/server/review-tracker.mjs`, expression: 'process.env.CODEX_BIN || "codex"', sites: 1, note: "lists the companion CLI's MCP servers (`mcp list --json`) for lane configuration; the binary is overridable by CODEX_BIN" },
  { file: `${RT}/server/rex.mjs`, expression: 'process.env.REX_BIN || "rex"', sites: 1, note: "the Rex terminal CLI (REX_BIN overrides it); with REVIEW_TRACKER_REX=0 it is never reached" },
  { file: `${RT}/test/creation-gate.test.mjs`, expression: "command", sites: 1, note: "starts the tracker server under test (the node binary with the server path) and talks MCP to it over standard input" },
  { file: `${RT}/test/deployment-snapshot-no-setup.test.mjs`, expression: "argv[0]", sites: 1, note: "the saved deployment fixture invokes its rendered command through the explicit /bin/sh path" },
  { file: `${RT}/test/dispatch.mjs`, expression: "REAL_CLAUDE", sites: 1, note: "only when an installed companion CLI is named by the test's own environment: runs its --help to check the dispatch flags against it" },
  { file: `${RT}/test/fixtures/rex/fake-cli.mjs`, expression: "notify[0]", sites: 1, note: "the fake companion CLI calls the notify hook program that the code under test configured, with a fixed payload" },
  { file: `${RT}/test/preview-plan-login-path.test.mjs`, expression: "NODE", sites: 2, note: "NODE is process.execPath: the running node binary runs preview_plan.mjs, with and without a plan argument" },
  { file: `${RT}/test/repro-node22-entry-file.test.mjs`, expression: "NODE22", sites: 1, note: "the nvm-installed Node 22 binary run with --version to confirm the repro has the Node 22 runtime it needs" },
  { file: `${RT}/test/mutants-run.mjs`, expression: "cmd", sites: 1, note: "run(): the mutant runner's own child (node with a suite or the impl-seq driver, or git) in a private copy of the tracker" },
  { file: `${RT}/test/routing-ac17-pin-credit-repro.test.mjs`, expression: "binary", sites: 1, note: "nodeMajor: a candidate Node 24+ binary (ROUTING_PINS_NODE, the running node, nvm or PATH) run with --version to read its major version" },
  { file: `${RT}/test/routing-ac17-pin-credit-repro.test.mjs`, expression: "nodeBinary", sites: 1, note: "the resolved Node 24+ binary running routing-pins.mjs (the pins runner) with the AC-17 case, whose credited output the repro asserts on" },
  { file: `${RT}/server/verification-evidence.mjs`, expression: "command", sites: 1, note: "the exec wrapper of verification-map evidence collection; its callers pass the literal docker command and its arguments" },
  { file: `${RT}/test/verification-map-check.test.mjs`, expression: "dock.bin", sites: 2, note: "the fake docker binary that installVmapDocker writes into the test's own temp root, run directly and for compose up" },
  { file: `${RT}/test/verification-map-cli.test.mjs`, expression: "described.out.run_command", sites: 1, note: "runs the verification-map CLI's own described run command (node with the CLI path) to check that it works as printed" },
  { file: `${RT}/test/workspace-info-concurrent-status.test.mjs`, expression: "NODE", sites: 1, note: "NODE is process.execPath: the running node binary runs workspace_info.mjs against the fixture workspace and plan" },
  { file: `${RT}/test/zero-test-property.test.mjs`, expression: "MODEL_SHELL", sites: 1, note: "the model's shell (bash) running a generated check command to compare its exit and report with the model" },
  { file: `${RT}/test/guard-record-range-identity.test.mjs`, expression: "cmd", sites: 1, note: "the test's run helper: git on the test's own temp repo, or process.execPath running the guard-record script under test" },
  { file: `${RT}/test/guard-record-same-head-rollback.test.mjs`, expression: "command", sites: 1, note: "the test's run helper: git on the test's own temp repo, or process.execPath running the guard-record script under test" },
  { file: `${RT}/test/guard-record-unchanged-shared-symbol.test.mjs`, expression: "command", sites: 1, note: "the test's run helper: git on the test's own temp repo, or process.execPath running the guard-record script under test" },
  { file: "plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs", expression: "argv[0]", sites: 1, note: "the counterexample replay, only with --run-replay: the first word of the replay command declared in Coverage.json, run without a shell in the replay's temporary worktree" },
];
const frozenKey = (file, expression) => `${file}\t${expression}`;

export function siteProblems(files, frozen = FROZEN_SITES) {
  const problems = [];
  const seen = new Map();
  for (const f of files) {
    if (!/\.(?:mjs|js)$/.test(f.path)) continue;
    for (const s of callSites(f.text)) {
      if (literalValue(s.expr) !== null || s.expr === RUNNING_NODE) continue;
      const key = frozenKey(f.path, s.expr);
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
  const listed = new Map(frozen.map((e) => [frozenKey(e.file, e.expression), e]));
  for (const [key, n] of seen) {
    const [file, expression] = key.split("\t");
    const entry = listed.get(key);
    if (!entry) problems.push(`${file}: ${n} call(s) with the non-literal command ${expression} are not in the frozen list`);
    else if (entry.sites !== n) problems.push(`${file}: ${n} call(s) with the command ${expression}, the frozen list has ${entry.sites}`);
  }
  for (const [key, e] of listed) if (!seen.has(key)) problems.push(`${e.file}: the frozen list names the command ${e.expression}, which no call site uses`);
  return problems;
}

// ---- R-exec: a test counts as run only when its body reaches its last statement, which calls end()
const guard = execGuard();
function t(name, fn) { test(name, guard.wrap(name, fn)); }

const manifestProblems = (manifest, label) => {
  const names = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap((k) => Object.keys(manifest[k] ?? {}));
  const bad = names.filter((n) => n.toLowerCase().split(/[^a-z0-9]+/).some((seg) => FORBIDDEN_PACKAGE_WORDS.includes(seg)));
  return bad.map((n) => `${label} declares ${n}`);
};
const commandV = (tool, pathEnv) => spawnSync("sh", ["-c", 'command -v -- "$1"', "sh", tool], { env: { PATH: pathEnv }, encoding: "utf8" }).status === 0;

// ---- P-9.1
t("P-9.1 every package of test/package-lock.json is vendored under test/node_modules at its locked version", (ctx, end) => {
  const lock = JSON.parse(fs.readFileSync(path.join(HERE, "package-lock.json"), "utf8"));
  const entries = Object.entries(lock.packages ?? {}).filter(([key]) => key !== "");
  assert.ok(entries.length >= 1, "the lock lists at least fast-check");
  assert.ok(entries.some(([key]) => key === "node_modules/fast-check"), "fast-check is locked");
  for (const [key, locked] of entries) {
    assert.match(key, /^node_modules\//, `${key} is not under node_modules`);
    const manifest = path.join(HERE, key, "package.json");
    assert.ok(fs.existsSync(manifest), `${key} is not vendored (${manifest} is missing)`);
    assert.equal(JSON.parse(fs.readFileSync(manifest, "utf8")).version, locked.version, `${key} is vendored at another version than the lock's ${locked.version}`);
  }
  end();
});

t("P-9.1 fast-check resolves from inside R/test/node_modules with NODE_PATH unset", (ctx, end) => {
  const env = childEnv();
  delete env.NODE_PATH;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(LIBRARY)}); console.log(import.meta.resolve(${JSON.stringify(LIBRARY)}))`], { cwd: HERE, env, encoding: "utf8" });
  assert.equal(r.status, 0, `importing the property library failed: ${r.stderr}`);
  const resolved = fs.realpathSync(fileURLToPath(r.stdout.trim()));
  const vendored = fs.realpathSync(path.join(HERE, "node_modules"));
  assert.ok(resolved.startsWith(vendored + path.sep), `fast-check resolved to ${resolved}, outside ${vendored}`);
  end();
});

t("P-9.1 none of the absent tools resolves on the ordinary suite's system path", (ctx, end) => {
  const found = ABSENT_TOOLS.filter((tool) => commandV(tool, SYSTEM_PATH));
  assert.deepEqual(found, [], `resolves on ${SYSTEM_PATH}`);
  // the probe itself works: a tool that is there resolves
  assert.equal(commandV("sh", SYSTEM_PATH), true);
  end();
});

// ---- P-9.2
t("P-9.2 neither package.json declares a Rust, napi, neon or like package", (ctx, end) => {
  for (const rel of ["test/package.json", "server/package.json"]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(R, rel), "utf8"));
    assert.deepEqual(manifestProblems(manifest, rel), []);
  }
  const lock = JSON.parse(fs.readFileSync(path.join(HERE, "package-lock.json"), "utf8"));
  const locked = Object.keys(lock.packages ?? {}).filter((k) => k !== "").map((k) => k.replace(/^.*node_modules\//, ""));
  assert.deepEqual(manifestProblems({ dependencies: Object.fromEntries(locked.map((n) => [n, "x"])) }, "test/package-lock.json"), []);
  // negative fixtures: each name that is not allowed is found
  for (const name of ["napi", "@napi-rs/cli", "neon-cli", "@neon-rs/load", "rust-analyzer", MENTION_WORDS[0], `${MENTION_WORDS[2]}-bindings`]) {
    assert.equal(manifestProblems({ devDependencies: { [name]: "1.0.0" } }, "fixture").length, 1, name);
  }
  assert.deepEqual(manifestProblems({ dependencies: { "fast-check": "4.11.0", "pure-rand": "7.0.0", trust: "1" } }, "fixture"), []);
  end();
});

const realFiles = scannedFiles();

t("P-9.2 every line of the scanned files that mentions an absent tool is in the 4c6a4fb listing", (ctx, end) => {
  assert.ok(BASE_LISTING.length > 0 && BASE_LISTING.every((l) => /^plugins\//.test(l) && l.includes("\t")), "the base listing is the golden fixture's path<TAB>line rows");
  assert.ok(realFiles.some((f) => f.path === `${RT}/bin/check-delta.mjs`) && realFiles.some((f) => f.path === DRIVER) && realFiles.some((f) => f.path === SELF), "the scan reaches bin, test and the two new files");
  assert.deepEqual(mentionProblems(realFiles), []);
  // the unchanged base mentions are what the listing holds: check-delta's metadata probe and the log strings of test/reliability.mjs
  const now = new Set(realFiles.flatMap((f) => (isSpecial(f.path) || isTestFile(f.path) ? [] : mentionLines(f))));
  assert.ok([...now].some((l) => l.startsWith(`${RT}/bin/check-delta.mjs\t`) && l.includes(`[${JSON.stringify(MENTION_WORDS[1])}, ["--version"]]`)), "the optional metadata probe is among them");
  assert.ok([...now].some((l) => l.startsWith(`${RT}/test/reliability.mjs\t`)), "the log fixture strings of reliability.mjs are among them");
  end();
});

t("P-9.2 a new mention in a scanned file fails, in code, in a script, in a skill script and in a changed base line", (ctx, end) => {
  const w = MENTION_WORDS[0], x = MENTION_WORDS[1], e = MENTION_WORDS[2];
  for (const f of [
    { path: `${RT}/bin/new-tool.mjs`, text: `import { spawnSync } from "node:child_process";\nspawnSync("${w}", ["build"]);\n` },
    { path: `${RT}/server/new.mjs`, text: `// builds with ${x}\n` },
    { path: `${RT}/test/new-runner.sh`, text: `#!/bin/zsh\n${e} run\n` },
    { path: "plugins/spec-workflow/skills/demo/scripts/run", text: `#!/bin/sh\n${w} test\n` },
    { path: `${RT}/server/review-tracker.mjs`, text: `const a = "${w} test --release";\n` },
  ]) assert.equal(mentionProblems([f]).length, 1, `${f.path} with a new mention is accepted`);
  // a mention of the base listing, unchanged, passes; the same file with a changed line fails
  const baseRow = BASE_LISTING.find((l) => l.startsWith(`${RT}/test/reliability.mjs\t`));
  const [basePath, baseLine] = baseRow.split("\t");
  assert.deepEqual(mentionProblems([{ path: basePath, text: `${baseLine}\n` }]), []);
  assert.equal(mentionProblems([{ path: basePath, text: `${baseLine} // changed\n` }]).length, 1);
  // the scan skips vendored code and the companions
  assert.deepEqual(realFiles.filter((f) => f.path.split("/").includes("node_modules") || f.path.startsWith(`${RT}/companions/`)), []);
  end();
});

t("P-9.2 the two files that name the tools hold the names only in their declared lists, used only for lookups", (ctx, end) => {
  const driver = realFiles.find((f) => f.path === DRIVER);
  const self = realFiles.find((f) => f.path === SELF);
  assert.deepEqual(absentListProblems(driver), []);
  assert.deepEqual(absentListProblems(self), []);
  const driverList = driver.text.match(new RegExp(`^${LIST_NAME[DRIVER]}=.*$`, "m"))?.[0] ?? "";
  assert.ok(MENTION_WORDS.slice(0, 2).every((w) => new RegExp(`\\b${w}\\b`).test(driverList)), "the driver's list names the Rust tools it checks");
  // negative fixtures: a second mention, a use that is not a lookup, and a second list
  const w = MENTION_WORDS[0], dn = LIST_NAME[DRIVER], sn = LIST_NAME[SELF];
  assert.equal(absentListProblems({ path: DRIVER, text: `${driver.text}\n# ${w} is slow\n` }).length, 1);
  assert.equal(absentListProblems({ path: DRIVER, text: `${driver.text}\nprint $${dn}\n` }).length, 1);
  assert.equal(absentListProblems({ path: DRIVER, text: `${driver.text}\nother_tools=(${w})\n` }).length, 1);
  assert.equal(absentListProblems({ path: SELF, text: `${self.text}\nconst second = ["${w}"];\n` }).length, 1);
  assert.equal(absentListProblems({ path: SELF, text: `${self.text}\nconsole.log(${sn});\n` }).length, 1);
  assert.equal(absentListProblems({ path: SELF, text: self.text.replace(new RegExp(`^const ${sn} = .*$`, "m"), "") }).length > 0, true);
  end();
});

const frozenFixtureFiles = () => realFiles.filter((f) => /\.(?:mjs|js)$/.test(f.path));

t("P-9.2 every spawn/exec call with a non-literal command is in the frozen list, and a changed expression or a new site fails", (ctx, end) => {
  assert.deepEqual(siteProblems(realFiles), []);
  const real = frozenFixtureFiles();
  const sites = real.flatMap((f) => callSites(f.text).map((s) => ({ ...s, file: f.path })));
  assert.ok(sites.length > 100, "the scan finds the suite's call sites");
  assert.ok(FROZEN_SITES.every((e) => e.file && e.expression && e.sites >= 1 && e.note.length > 20), "each entry has its file, expression, count and a note");
  // the probe list of check-delta is found and frozen
  assert.ok(sites.some((s) => s.file === `${RT}/bin/check-delta.mjs` && s.expr === "tool"));
  // negative: one expression changed
  const changed = real.map((f) => (f.path === `${RT}/bin/check-delta.mjs` ? { ...f, text: f.text.replace("spawnSync(tool, args,", "spawnSync(tool2, args,") } : f));
  assert.notEqual(changed.find((f) => f.path === `${RT}/bin/check-delta.mjs`).text, real.find((f) => f.path === `${RT}/bin/check-delta.mjs`).text, "the fixture really changed the source");
  assert.equal(siteProblems(changed).length, 2, "the new expression is not listed and the listed one is gone");
  // negative: a new site in a new file; a new site with another expression in a listed file
  const extra = { path: `${RT}/bin/another.mjs`, text: 'import { spawn } from "node:child_process";\nspawn(someProgram, []);\n' };
  assert.equal(siteProblems([...real, extra]).length, 1);
  const sameFile = real.map((f) => (f.path === `${RT}/server/rex.mjs` ? { ...f, text: `${f.text}\nspawnSync(other, []);\n` } : f));
  assert.equal(siteProblems(sameFile).length, 1);
  const twice = real.map((f) => (f.path === `${RT}/server/rex.mjs` ? { ...f, text: `${f.text}\nspawnSync(process.env.REX_BIN || "rex", []);\n` } : f));
  assert.equal(siteProblems(twice).length, 1, "a second site with a listed expression is a new site");
  // a literal command and the running node are not sites; calls inside comments and strings are not calls
  assert.deepEqual(siteProblems([{ path: "x.mjs", text: 'import { spawnSync } from "node:child_process";\nspawnSync("git", []);\nspawnSync(process.execPath, []);\n// spawnSync(nope, [])\nconst s = "spawnSync(nope)";\nconst re = /spawnSync(nope)/;\n' }], []), []);
  // a call through the module name and through an alias are found
  assert.equal(callSites('import cp from "node:child_process";\ncp.execFileSync(prog, []);').length, 1);
  assert.equal(callSites('import { spawnSync as run } from "node:child_process";\nrun(prog, []);').length, 1);
  assert.equal(callSites("const { exec } = require('child_process');\nexec(`${prog} x`);").length, 1);
  assert.equal(callSites('const re = /x/;\nre.exec(line);').length, 0);
  end();
});

// ---- P-9.3
t("P-9.3 a fixture string holding runner output is not a mention in a test file, while a test that spawns one of the tools fails", (ctx, end) => {
  const [w, x, e] = MENTION_WORDS;
  const header = 'import { spawnSync, execSync, execFileSync } from "node:child_process";\n';
  const check = (text, p = `${RT}/test/fixture-case.test.mjs`) => mentionProblems([{ path: p, text: header + text }], []);
  // fixture data: the runner's output, a command string given to the parser, a comment
  assert.deepEqual(check(`const cmd = "${w} test";\nconst log = "test result: ok. 3 passed; 0 failed";\n// ${x} --version\nspawnSync("sh", ["-c", "echo ${w} test"]);\n`), []);
  assert.deepEqual(check(`const fixture = { cmd: "${w} test", out: "${e}" };\n`, `${RT}/test/helpers/cases.mjs`), []);
  // a spawn of one of the tools
  assert.equal(check(`spawnSync("${w}", ["test"]);\n`).length, 1);
  assert.equal(check(`spawnSync('/usr/local/bin/${x}', ["--version"]);\n`).length, 1);
  assert.equal(check(`execSync("${w} test");\n`).length, 1);
  assert.equal(check(`execFileSync("${e}", []);\n`, `${RT}/test/helpers/cases.mjs`).length, 1);
  assert.equal(check(`spawnSync("sh", ["-c", "${w} test --release"]);\n`).length, 1);
  assert.equal(check(`spawnSync("zsh", ['-c', \`${x} main.rs\`]);\n`).length, 1);
  // a spawn that merely runs something else with the word as an argument is not one
  assert.deepEqual(check(`spawnSync("git", ["grep", "${w}"]);\n`), []);
  end();
});

// R-exec: every declared test reached its last statement
test("guard: executed-count", () => {
  assert.deepEqual(guard.problems(), [], "declared tests that did not run to their last assertion");
  assert.deepEqual(guard.declared.map((d) => d.name), [
    "P-9.1 every package of test/package-lock.json is vendored under test/node_modules at its locked version",
    "P-9.1 fast-check resolves from inside R/test/node_modules with NODE_PATH unset",
    "P-9.1 none of the absent tools resolves on the ordinary suite's system path",
    "P-9.2 neither package.json declares a Rust, napi, neon or like package",
    "P-9.2 every line of the scanned files that mentions an absent tool is in the 4c6a4fb listing",
    "P-9.2 a new mention in a scanned file fails, in code, in a script, in a skill script and in a changed base line",
    "P-9.2 the two files that name the tools hold the names only in their declared lists, used only for lookups",
    "P-9.2 every spawn/exec call with a non-literal command is in the frozen list, and a changed expression or a new site fails",
    "P-9.3 a fixture string holding runner output is not a mention in a test file, while a test that spawns one of the tools fails",
  ]);
});
