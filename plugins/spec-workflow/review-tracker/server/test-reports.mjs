import path from "node:path";
import { createRequire } from "node:module";
import { DOMParser } from "@xmldom/xmldom";
import { INSPECT_ONLY } from "../bin/check-delta.mjs";
import { isAssertion, isLoadFailure } from "./repro-evidence.mjs";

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

const wordSet = (text) => new Set(text.split(" "));
// Each package runner: the options that take the next word as their value, the options that take none, and the subcommands
// that run a program. Any other option may take a value or not, so the program behind it is unknown.
const PACKAGE_RUNNERS = {
  npx: { values: wordSet("-p --package -w --workspace --prefix --registry --cache --loglevel"), flags: wordSet("-y --yes --no --no-install -q --quiet --silent --offline --prefer-offline"), runs: new Set() },
  bunx: { values: wordSet("-p --package"), flags: wordSet("--bun --silent --verbose --no-install"), runs: new Set() },
  pnpm: { values: wordSet("-F --filter --filter-prod -C --dir --package --reporter --loglevel --workspace-concurrency"),
    flags: wordSet("-s --silent -w --workspace-root --stream --color --no-color --no-bail --offline --if-present --fail-if-no-match"), runs: wordSet("exec run dlx") },
  yarn: { values: wordSet("workspace --cwd -p --package"), flags: wordSet("-s --silent -q --quiet -T --top-level -B --binaries-only --offline --non-interactive"), runs: wordSet("exec run dlx") },
};

// The command a package runner starts, or the command itself without one. Null when the runner's options cannot be read.
function unwrapped(command) {
  const program = path.basename(command[0]);
  if (!Object.hasOwn(PACKAGE_RUNNERS, program)) return command;
  const { values, flags, runs } = PACKAGE_RUNNERS[program];
  let subcommand = false;
  for (let i = 1; i < command.length; i++) {
    const word = command[i];
    if (values.has(word)) i++;
    else if (!subcommand && runs.has(word)) subcommand = true;
    else if (!word.startsWith("-")) return command.slice(i);
    else if (!flags.has(word) && !/^--[\w-]+=/.test(word)) return null;
  }
  return null;
}

export const vitestFlags = (report) => ["--reporter=default", "--reporter=junit", `--outputFile.junit=${report}`];
const phpunitFlags = (report) => ["--log-junit", report];
const pytestFlags = (report) => [`--junitxml=${report}`];

function junitFlags(command) {
  const [first, ...args] = unwrapped(command) ?? [""];
  const program = path.basename(first);
  if (program === "vitest" || (program === "encore" && args[0] === "test")) return vitestFlags;
  if (program === "phpunit" || program === "pest") return phpunitFlags;
  if (program === "php" && path.basename(args[0] ?? "") === "artisan" && args[1] === "test") return phpunitFlags;
  return program === "pytest" ? pytestFlags : null;
}

const VALUE_OPTIONS = wordSet("--prefix --filter -F -C --dir --cwd --workspace");
const NPM_SCRIPT_COMMANDS = wordSet("test t run run-script");
const NOT_A_SCRIPT = wordSet("exec dlx add install");
const OTHER_TEST_RUNNERS = wordSet("vitest encore phpunit pest pytest jest mocha playwright cypress");

function runsScript(command) {
  const program = path.basename(command[0]);
  if (program === "make" || program === "just") return true;
  const args = command.slice(1);
  if (args.some((word) => OTHER_TEST_RUNNERS.has(path.basename(word)))) return false;
  const takesValue = (word) => VALUE_OPTIONS.has(word) || (word === "-w" && program === "npm");
  const subcommand = args.find((word, i) => !word.startsWith("-") && !takesValue(args[i - 1]));
  if (program === "npm") return NPM_SCRIPT_COMMANDS.has(subcommand);
  if (program === "bun") return subcommand === "run";
  return (program === "pnpm" || program === "yarn") && subcommand !== undefined && !NOT_A_SCRIPT.has(subcommand);
}

const NODE_VALUE_OPTIONS = wordSet("--import --require -r --loader --experimental-loader --conditions -C --env-file");
const NODE_TEST_FILE = /[._-](?:test|spec)\.[cm]?[jt]sx?$/;

function runsNodeTests(command) {
  const at = command.findIndex((word) => /^node(?:js)?$/.test(path.basename(word)));
  if (at < 0) return false;
  const args = command.slice(at + 1);
  return args.includes("--test") || NODE_TEST_FILE.test(args.find((word, i) => !word.startsWith("-") && !NODE_VALUE_OPTIONS.has(args[i - 1])) ?? "");
}

const SHELLS = wordSet("sh bash dash zsh");
const MAX_NESTED_SHELLS = 4;

// Every simple command that is run, those of a `sh -c` script included. A program that only prints or inspects its words runs none of them.
function programCalls({ nodes }, depth = 0) {
  return nodes.filter((node) => node.type === "CallExpr" && node.args?.length).map(argWords).flatMap((command) => {
    const program = path.basename(command[0]);
    if (INSPECT_ONLY.has(program)) return [];
    const at = SHELLS.has(program) ? command.findIndex((word) => /^-[a-z]*c$/.test(word)) : -1;
    if (at < 0) return [command];
    const script = depth < MAX_NESTED_SHELLS && parseShell((command[at + 1] ?? "").replaceAll(EXPANSION, "$_"));
    return script ? programCalls(script, depth + 1) : [];
  });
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
  const command = appendableWords(text, shell);
  const flags = command && junitFlags(command);
  if (flags) return { kind: "junit", flags };
  const calls = programCalls(shell);
  if (calls.some(junitFlags)) return null;
  return calls.some((call) => runsScript(call) || runsNodeTests(call)) ? { kind: "node" } : null;
}

const PACKAGE_RUNNER_WORD = /^(?:exec|run|dlx|-y|--yes|--no|--no-install|--bun|-s|--silent)$/;
const MOVES_TEST_ROOT = /^(?:--root|-r)(?:=|$)/;

/**
 * What a command names to its test runner when it is one call of the runner itself, after at most one `cd <folder> &&`: the folder that
 * the runner's report counts paths from, and the words that are no option. Null for every other command, and for one that moves that folder.
 * @returns {{folder: string, operands: string[]} | null}
 */
export function namedToRunner(cmd) {
  const shell = parseShell(cmd);
  const words = shell && appendableWords(cmd, shell);
  const command = words && unwrapped(words);
  if (!command || !words.slice(1, words.length - command.length).every((word) => PACKAGE_RUNNER_WORD.test(word))) return null;
  const [program, first] = command.map((word) => path.basename(word));
  if (!junitFlags(command) && !/^node(?:js)?$/.test(program)) return null;
  if (command.some((word) => MOVES_TEST_ROOT.test(word))) return null;
  const subcommands = { vitest: first === "run" ? 1 : 0, encore: 1, php: 2 }[program] ?? 0;
  const { type, x } = shell.tree.stmts[0].cmd;
  return { folder: type === "BinaryCmd" ? argWords(x.cmd)[1] : ".", operands: command.slice(1 + subcommands).filter((word) => !word.startsWith("-")) };
}

const hasName = (testcase) => Boolean(testcase.getAttribute("name")?.trim());

function isAssertionFailure(failure) {
  const type = failure.getAttribute("type");
  const message = failure.getAttribute("message") ?? "";
  return type ? isAssertion(type) : isAssertion(message.split(":")[0]) || /^assert\s/.test(message);
}

const hasOnlyAssertionFailures = (testcase) => Array.from(testcase.childNodes)
  .every((child) => child.nodeName !== "error" && (child.nodeName !== "failure" || isAssertionFailure(child)));

function testcaseResult(testcase) {
  const children = Array.from(testcase.childNodes);
  const has = (tag) => children.some(({ nodeName }) => nodeName === tag);
  if (has("skipped")) return { result: "skipped" };
  const failures = children.filter(({ nodeName }) => nodeName === "failure");
  if (!failures.length) return { result: has("error") ? "error" : "passed" };
  const didNotLoad = failures.some((failure) => isLoadFailure({ type: failure.getAttribute("type") ?? "", message: failure.getAttribute("message") ?? "", text: failure.textContent }));
  if (!didNotLoad) return { result: "failed" };
  // Vitest reports a test file that did not load as a testcase named like the file
  const isTestFile = hasName(testcase) && testcase.getAttribute("name") === testcase.getAttribute("classname");
  return isTestFile ? { result: "failed", file_failure: true } : { result: "error" };
}

const FORBIDDEN_CHARACTER = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const SECTION_WITHOUT_REFERENCES = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g;
const REFERENCE = /&(?:#(\d+);|#x([\da-fA-F]+);|[^\s&;#]+;)?/g;

const NAME_START = ":A-Z_a-z\\u{C0}-\\u{D6}\\u{D8}-\\u{F6}\\u{F8}-\\u{2FF}\\u{370}-\\u{37D}\\u{37F}-\\u{1FFF}\\u{200C}\\u{200D}\\u{2070}-\\u{218F}"
  + "\\u{2C00}-\\u{2FEF}\\u{3001}-\\u{D7FF}\\u{F900}-\\u{FDCF}\\u{FDF0}-\\u{FFFD}\\u{10000}-\\u{EFFFF}";
const NAME = `[${NAME_START}][${NAME_START}\\-.0-9\\u{B7}\\u{300}-\\u{36F}\\u{203F}\\u{2040}]*`;
const SPACE = "[ \\t\\r\\n]";
const EQUALS = `${SPACE}*=${SPACE}*`;
const quoted = (value) => `(?:"${value}"|'${value}')`;
const VALID_REFERENCE = "&(?:lt|gt|amp|apos|quot|#\\d+|#x[\\da-fA-F]+);";
const attributeText = (quote) => `${quote}[^<&${quote}]*(?:${VALID_REFERENCE}[^<&${quote}]*)*${quote}`;
const ATTRIBUTE = `${SPACE}+${NAME}${EQUALS}(?:${attributeText('"')}|${attributeText("'")})`;
const XML_DECLARATION = new RegExp(`^<\\?xml${SPACE}+version${EQUALS}${quoted("1\\.\\d+")}(?:${SPACE}+encoding${EQUALS}${quoted("[A-Za-z][\\w.\\-]*")})?`
  + `(?:${SPACE}+standalone${EQUALS}${quoted("(?:yes|no)")})?${SPACE}*\\?>`, "u");
const MARKUP = new RegExp([
  `<(?<opened>${NAME})(?:${ATTRIBUTE})*${SPACE}*(?<empty>/?)>`,
  `</(?<closed>${NAME})${SPACE}*>`,
  `(?<misc>${SPACE}+(?=<|$)|<!--(?<comment>[^]*?)-->|<\\?(?![Xx][Mm][Ll](?:${SPACE}|\\?>))${NAME}(?:${SPACE}[^]*?)?\\?>)`,
  "<!\\[CDATA\\[[^]*?\\]\\]>",
  `(?<text>[^<&]+)|${VALID_REFERENCE}`,
].join("|"), "uy");

// The XML 1.0 grammar for one document. xmldom reads on past "]]>" in text, content or an end tag after the root, "/ >" and
// U+0085 as a space. A document type declaration is refused: it can define entities that nothing here reads.
function hasDocumentGrammar(xml) {
  const open = [];
  let roots = 0;
  MARKUP.lastIndex = XML_DECLARATION.exec(xml)?.[0].length ?? 0;
  while (MARKUP.lastIndex < xml.length) {
    const { opened, empty, closed, misc, comment, text } = MARKUP.exec(xml)?.groups ?? {};
    if (MARKUP.lastIndex === 0) return false;
    if (comment?.includes("--") || comment?.endsWith("-")) return false;
    if (misc !== undefined) continue;
    if (opened !== undefined) {
      if (!open.length && ++roots > 1) return false;
      if (!empty) open.push(opened);
    } else if (closed !== undefined) {
      if (open.pop() !== closed) return false;
    } else if (!open.length || text?.includes("]]>")) return false;
  }
  return roots === 1 && !open.length;
}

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

const attributesOf = (element, keys) => Object.fromEntries(keys.filter((key) => element.hasAttribute(key)).map((key) => [key, element.getAttribute(key)]));

function suitesAround(element) {
  const suites = [];
  for (let node = element.parentNode; node; node = node.parentNode) if (node.nodeName === "testsuite") suites.unshift(node);
  return suites;
}
const pathOfSuites = (suites) => suites.map((suite) => `${JSON.stringify(attributesOf(suite, ["name", "file", "package"]))} > `).join("");

const isRootWithoutAttributes = (suite) => suite === suite.ownerDocument.documentElement && !["name", "file", "package"].some((key) => suite.hasAttribute(key));

function testcaseName(testcase) {
  const attributes = attributesOf(testcase, ["file", "classname", "name"]);
  const values = Object.values(attributes);
  const readsOneWay = ["name", "classname,name", "file,classname,name"].includes(Object.keys(attributes).join())
    && !values[0].startsWith("{") && !values.some((value) => value.includes("|"));
  return readsOneWay ? values.join(" | ") : JSON.stringify(attributes);
}

/**
 * The tests of a JUnit report, one entry per `testcase`. Null when the text is not well-formed XML or names no test.
 * `name`: the `testsuite` elements around the testcase, outermost first, each as JSON of its name, file and package, then the
 * testcase's own file, class and name; as JSON too when these could be read in more than one way. `unclear_suite`: a suite
 * around the testcase stands more than once in the report, so the name does not say which one the test is in.
 * A root `testsuite` without name, file and package is left out of `name`: every test of the report is inside it.
 * `error`: the testcase has an `error`, or its `failure` is code that did not load. `file_failure`: the entry is no test but
 * a test file that did not load. `unidentified`: the testcase has no name. With `parts` each test also has `title`, `suites` (the names
 * of those around it), `source` (its file, or else its class name, which is the file for Vitest and the module for pytest) and
 * `assertion` (nothing but assertions failed in it).
 * @returns {{name: string, result: "passed" | "failed" | "skipped" | "error", file_failure?: true, unclear_suite?: true, unidentified?: true, title?: string, suites?: string[], source?: string, assertion?: boolean}[] | null}
 */
export function readJUnit(xml, { parts } = {}) {
  const text = String(xml ?? "").replace(/^\uFEFF/, "");
  let document;
  try {
    if (breaksCharacterRules(text) || !hasDocumentGrammar(text)) return null;
    const onError = (level, message) => { throw new Error(`${level}: ${message}`); };
    document = new DOMParser({ onError }).parseFromString(text, "text/xml");
  } catch {
    return null;
  }
  const testcases = Array.from(document.getElementsByTagName("testcase"));
  if (!testcases.length) return null;
  const timesReported = new Map();
  for (const suite of Array.from(document.getElementsByTagName("testsuite"))) {
    const suitePath = pathOfSuites([...suitesAround(suite), suite]);
    timesReported.set(suitePath, (timesReported.get(suitePath) ?? 0) + 1);
  }
  const partsOf = (testcase, suites) => ({
    title: testcase.getAttribute("name"),
    suites: suites.map((suite) => suite.getAttribute("name")).filter(Boolean),
    source: testcase.getAttribute("file") || testcase.getAttribute("classname") || "",
    assertion: hasOnlyAssertionFailures(testcase),
  });
  return testcases.map((testcase) => {
    const suites = suitesAround(testcase);
    const isUnclear = suites.some((_, depth) => timesReported.get(pathOfSuites(suites.slice(0, depth + 1))) !== 1);
    return {
      name: pathOfSuites(suites.filter((suite) => !isRootWithoutAttributes(suite))) + testcaseName(testcase),
      ...testcaseResult(testcase),
      ...(parts && partsOf(testcase, suites)),
      ...(isUnclear ? { unclear_suite: true } : {}),
      ...(hasName(testcase) ? {} : { unidentified: true }),
    };
  });
}
