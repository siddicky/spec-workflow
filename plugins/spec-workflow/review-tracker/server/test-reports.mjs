import path from "node:path";
import { createRequire } from "node:module";
import { DOMParser } from "@xmldom/xmldom";
import { isNodeRun } from "../bin/check-delta.mjs";

const shellSyntax = createRequire(import.meta.url)("sh-syntax/sync");

const EXPANSION = "\0";
const SUBSHELL_NODES = new Set(["CmdSubst", "ProcSubst"]);

function wordText(word) {
  const partText = (part) => {
    if (part.type === "Lit") return part.value.replace(/\\([\s\S])/g, "$1");
    if (part.type === "SglQuoted") return part.value;
    if (part.type === "DblQuoted") return part.parts.map(partText).join("");
    return EXPANSION;
  };
  return word.parts.map(partText).join("");
}

const argWords = (call) => (call.args ?? []).map(wordText);
const isPlainCall = (stmt) => stmt.cmd?.type === "CallExpr" && stmt.cmd.args?.length > 0
  && !stmt.negated && !stmt.background && !stmt.coprocess && !stmt.disown && !stmt.redirs?.length;

function parseShell(cmd) {
  try {
    const tree = shellSyntax.parse(cmd);
    const nodes = [];
    shellSyntax.walk(tree, (node) => { if (node) nodes.push(node); return true; });
    return { tree, nodes };
  } catch {
    return null;
  }
}

// The words of a command that flags can be appended to: one simple command that ends the text, after at most one `cd <dir> &&`.
function appendableWords(cmd, { tree, nodes }) {
  if (nodes.some((node) => SUBSHELL_NODES.has(node.type)) || tree.stmts.length !== 1) return null;
  let last = tree.stmts[0];
  if (last.cmd?.type === "BinaryCmd") {
    const { op, x, y } = last.cmd;
    if (op !== shellSyntax.BinCmdOperator.AndStmt || !isPlainCall(x)) return null;
    const [program, ...dirs] = argWords(x.cmd);
    if (program !== "cd" || dirs.length !== 1) return null;
    last = y;
  }
  if (!isPlainCall(last)) return null;
  if (Buffer.from(cmd, "utf8").subarray(last.cmd.end).toString("utf8").trim() !== "") return null;
  const words = argWords(last.cmd);
  return words.includes("--") ? null : words;
}

const WRAPPER_WORDS = {
  npx: new Set(["-y", "--yes", "--no", "--no-install"]),
  bunx: new Set(["--bun"]),
  pnpm: new Set(["exec", "-s", "--silent"]),
  yarn: new Set(["exec", "run", "-s", "--silent"]),
};
const vitestFlags = (report) => ["--reporter=default", "--reporter=junit", `--outputFile.junit=${report}`];
const phpunitFlags = (report) => ["--log-junit", report];
const pytestFlags = (report) => [`--junitxml=${report}`];

function junitFlags([first, ...args]) {
  const program = path.basename(first);
  if (Object.hasOwn(WRAPPER_WORDS, program))
    return args.find((word) => !WRAPPER_WORDS[program].has(word)) === "vitest" ? vitestFlags : null;
  if (program === "vitest" || (program === "encore" && args[0] === "test")) return vitestFlags;
  if (program === "phpunit" || program === "pest") return phpunitFlags;
  if (program === "php" && path.basename(args[0] ?? "") === "artisan" && args[1] === "test") return phpunitFlags;
  return program === "pytest" ? pytestFlags : null;
}

const VALUE_OPTIONS = new Set(["--prefix", "--filter", "-F", "-C", "--dir", "--cwd", "-w", "--workspace"]);
const NPM_SCRIPT_COMMANDS = new Set(["test", "t", "run", "run-script"]);
const NOT_A_SCRIPT = new Set(["exec", "dlx", "add", "install", "vitest", "jest", "mocha", "playwright"]);

function runsScript(words) {
  const program = path.basename(words[0]);
  if (program === "make" || program === "just") return true;
  const command = words.slice(1).find((word, i) => !word.startsWith("-") && !VALUE_OPTIONS.has(words[i]));
  if (program === "npm") return NPM_SCRIPT_COMMANDS.has(command);
  if (program === "bun") return command === "run";
  return (program === "pnpm" || program === "yarn") && command !== undefined && !NOT_A_SCRIPT.has(command);
}

/**
 * How the tests of a check command are reported by name, or null when they are not.
 * `node`: Node's test runner writes the harness's report, asked for through NODE_OPTIONS.
 * `junit`: the runner writes a JUnit file when the words of `flags(reportPath)` are appended to the command.
 * @returns {{kind: "node"} | {kind: "junit", flags: (reportPath: string) => string[]} | null}
 */
export function twinRunner(cmd) {
  const text = String(cmd ?? "");
  const shell = parseShell(text);
  if (!shell) return null;
  const words = appendableWords(text, shell);
  const flags = words && junitFlags(words);
  if (flags) return { kind: "junit", flags };
  const calls = shell.nodes.filter((node) => node.type === "CallExpr" && node.args?.length).map(argWords);
  return isNodeRun(text) || calls.some(runsScript) ? { kind: "node" } : null;
}

function testcaseResult(testcase) {
  const children = new Set(Array.from(testcase.childNodes, (node) => node.nodeName));
  if (children.has("skipped")) return "skipped";
  if (children.has("failure")) return "failed";
  return children.has("error") ? "error" : "passed";
}

const FORBIDDEN_CHARACTER = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const SECTION_WITHOUT_REFERENCES = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g;
const REFERENCE = /&(?:#(\d+);|#x([\da-fA-F]+);|[^\s&;#]+;)?/g;

// xmldom accepts characters XML 1.0 forbids, numeric references to them, and an "&" that starts no reference.
function breaksCharacterRules(xml) {
  if (FORBIDDEN_CHARACTER.test(xml)) return true;
  const references = xml.replace(SECTION_WITHOUT_REFERENCES, " ").matchAll(REFERENCE);
  return Array.from(references).some(([reference, decimal, hex]) => {
    if (reference === "&") return true;
    if (!decimal && !hex) return false;
    const code = decimal ? parseInt(decimal, 10) : parseInt(hex, 16);
    return code > 0x10ffff || FORBIDDEN_CHARACTER.test(String.fromCodePoint(code));
  });
}

/**
 * The tests of a JUnit report, one entry per `testcase`. Null when the text is not well-formed XML or names no test.
 * @returns {{name: string, result: "passed" | "failed" | "skipped" | "error"}[] | null}
 */
export function readJUnit(xml) {
  const text = String(xml ?? "").replace(/^\uFEFF/, "");
  if (breaksCharacterRules(text)) return null;
  let document;
  try {
    const onError = (level, message) => { throw new Error(`${level}: ${message}`); };
    document = new DOMParser({ onError }).parseFromString(text, "text/xml");
  } catch {
    return null;
  }
  const testcases = Array.from(document.getElementsByTagName("testcase"));
  if (!testcases.length) return null;
  return testcases.map((testcase) => ({
    name: ["file", "classname", "name"].filter((key) => testcase.hasAttribute(key)).map((key) => testcase.getAttribute(key)).join(" | "),
    result: testcaseResult(testcase),
  }));
}
