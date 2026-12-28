import { isDeepStrictEqual } from "node:util";
import { isNodeRun } from "../bin/check-delta.mjs";

const TERMINAL_CONTROL = /\x1b(?:\[[0-?]*[ -\/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])|\x9b[0-?]*[ -\/]*[@-~]|[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g;
export const normalizedOutput = (text) => String(text ?? "").replace(/\r\n?/g, "\n").replace(TERMINAL_CONTROL, "");

const PYTEST_COUNT = String.raw`\d+ [a-z]+(?: [a-z]+)*`;
const PYTEST_OUTCOME = String.raw`\d+ (?:failed|passed|skipped|deselected|xfailed|xpassed|warnings?|errors?|rerun)`;
const TIME_STAMP = String.raw`(?:(?:\d{4}[-/]\d\d[-/]\d\d(?:T|[ \t]+)|[A-Z][a-z]{2}[ \t]+\d{1,2}[ \t]+)?\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?(?:[ \t]?(?:Z|[+-]\d\d:?\d\d))?)`;
const LINE_PREFIX = String.raw`(?:(?:\[[^\]\n]*\]|[^\s|[\]]+[ \t]*\||${TIME_STAMP})[ \t]+)+`;
const CLOSING_LINE = new RegExp(String.raw`^(?<prefix>${LINE_PREFIX})?(?<closing>${[
  String.raw`(?:=+ )?(?:(?:no|\d+(?:/\d+)?) tests? (?:ran|collected)[^\n]*|(?=[^\n]*\b${PYTEST_OUTCOME}(?:,| in ))${PYTEST_COUNT}(?:, ${PYTEST_COUNT})*) in \d+(?:\.\d+)?s(?: \([\d:, a-z]+\))?(?: =+)?`,
  String.raw`Tests: \d+, Assertions: \d+[^\n]*`,
  String.raw`OK \(\d+ tests?[^\n]*`,
  String.raw`No tests executed!`,
].join("|")})[ \t]*$`, "gm");

function phpunitOutcomes(line) {
  const { tests, assertions, failures = 0, ...others } = Object.fromEntries(
    [...line.matchAll(/([A-Z][A-Za-z ]*): (\d+)/g)].map(([, label, count]) => [label.toLowerCase(), Number(count)]));
  const outcomes = Object.fromEntries(Object.entries(others).filter(([label]) => !/(?:deprecations|notices)$/.test(label)));
  const notPassed = Object.values(outcomes).reduce((sum, count) => sum + count, failures);
  return { ...outcomes, failed: failures, passed: tests - notPassed };
}

function pytestOutcomes(line) {
  const beforeDuration = line.slice(0, line.lastIndexOf(" in "));
  const { warning, warnings, error = 0, errors = error, ...outcomes } = Object.fromEntries(
    [...beforeDuration.matchAll(/(\d+) ([a-z]+(?: [a-z]+)*)/g)].map(([, count, label]) => [label, Number(count)]));
  return { ...outcomes, errors };
}

// Every outcome that a closing line states, under pytest's name for it. Zero counts are left out: a line that does not name an
// outcome says the same as one that counts it as zero. PHPUnit takes a test with a warning from the passed ones, so there a
// warning is an outcome.
function closingLineOutcomes(line) {
  const outcomes = /^Tests: \d+, Assertions: /.test(line) ? phpunitOutcomes(line)
    : line.startsWith("OK (") ? { passed: Number(line.match(/\d+/)[0]) }
    : line === "No tests executed!" ? {}
    : pytestOutcomes(line);
  return Object.fromEntries(Object.entries(outcomes).filter(([, count]) => count !== 0));
}

/**
 * What the closing lines of pytest and PHPUnit in an output state, with or without a prefix (`[2/2] `, `web | `, a time stamp).
 * `agree`: every line states the same count of every outcome. `outcomes`: those counts, by pytest's names. `prefixed`: no line
 * stands without a prefix. Null when there is no such line.
 * @returns {{agree: boolean, outcomes: Record<string, number>, prefixed: boolean} | null}
 */
export function closingLines(output) {
  const closings = [...normalizedOutput(output).matchAll(CLOSING_LINE)].map(({ groups }) => groups);
  if (!closings.length) return null;
  const [outcomes, ...rest] = closings.map(({ closing }) => closingLineOutcomes(closing));
  return { agree: rest.every((others) => isDeepStrictEqual(others, outcomes)), outcomes, prefixed: closings.every(({ prefix }) => prefix) };
}

const programName = (name) => new RegExp(String.raw`(?<![\w.@-])(?:${name})(?![\w./-])`);
const NAMES_JEST = programName(String.raw`jest(?:-cli)?(?:\.js)?`);
const NAMES_VITEST = programName(String.raw`vitest(?:\.m?js)?|encore[ \t]+test`);
const NAMES_PYTEST_OR_PHPUNIT = programName(String.raw`pytest|py\.test|phpunit(?:\.phar)?`);
const JEST_SUMMARY_ROW = /(?:Test Suites|Tests|Snapshots):[ \t]+(?:\d+ [a-z]+, )*(?:\d+ of )?\d+ total\b/;
const JEST_NO_TESTS = /No tests found(?:, exiting with code \d| related to files)|^\s*No (?:tests|failed test) found\b/m;
const VITEST_SUMMARY_ROWS = /\bTest Files[ \t]+(?:\d|no tests)[^]*?\bTests[ \t]+(?:\d|no tests)/;

// Jest reports a failed test also when a hook threw before the body started, and its output does not prove which file ran.
// Vitest writes the same JSON report, but never `numRuntimeErrorTestSuites`.
function isJestRun(cmd, text) {
  return NAMES_JEST.test(cmd) || JEST_SUMMARY_ROW.test(text) || JEST_NO_TESTS.test(text)
    || (text.includes("numTotalTests") && text.includes("numRuntimeErrorTestSuites"));
}

const LITERAL_OR_COMMENT = new RegExp([
  String.raw`"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'`,
  "`(?:\\\\[^]|[^`\\\\])*`",
  String.raw`\/\/[^\n]*|\/\*[^]*?\*\/`,
  String.raw`(?<=(?:[(,=:[!&|?{]|=>|\breturn)\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/`,
].join("|"), "g");
const blank = (text) => text.replace(/[^\n]/g, " ");

/** JavaScript with its comments and the content of its strings and regular expressions blanked, so that each offset stays the same. */
function readScript(source) {
  source = String(source ?? "");
  const code = source.replace(LITERAL_OR_COMMENT, (token) => (/^\/[/*]/.test(token) ? blank(token) : `"${blank(token.slice(1, -1))}"`));
  return { source, code };
}

const textAt = ({ source }, [start, end]) => source.slice(start + 1, end - 1);
const importsFrom = (script, module) => [...script.code.matchAll(/\b(?:from|import|require)\s*\(?\s*("\s*")/gd)].some(({ indices }) => textAt(script, indices[1]) === module);

/** Every pair of brackets in the order of their opening ones, or null when they do not match. */
function bracketPairs(code) {
  const pairs = [];
  const open = [];
  for (const { 0: bracket, index } of code.matchAll(/[()[\]{}]/g)) {
    if ("([{".includes(bracket)) {
      open.push({ open: index, close: -1, closing: ")]}"["([{".indexOf(bracket)] });
      pairs.push(open.at(-1));
    } else {
      const pair = open.pop();
      if (pair?.closing !== bracket) return null;
      pair.close = index;
    }
  }
  return open.length ? null : pairs;
}

const literalPattern = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
const TEST_FUNCTIONS = ["test", "it"];

/** Whether a source binds a name anew: anywhere in it, a declaration, an import or a parameter, for the whole source. */
function isRebound(name, code, pairs) {
  const pattern = literalPattern(name);
  if (new RegExp(String.raw`\b(?:function\s*\*?|class)\s*${pattern}(?![\w$])|(?<![\w$.])${pattern}\s*=>`).test(code)) return true;
  const mentions = code.matchAll(new RegExp(String.raw`(?<![\w$.])(?<![?=]\s*)${pattern}(?![\w$])(?!\s*[(.<"])(\s*:)?`, "g"));
  return [...mentions].some(({ 1: colon, index }) => !colon || code[pairs.findLast(({ open, close }) => open < index && index < close)?.open] !== "{");
}

/** The names under which a source has Vitest's own `test` and `it`: imported from `vitest`, or global when nothing else takes the name. */
function vitestTestFunctions(script, pairs) {
  const own = [...TEST_FUNCTIONS];
  let { code } = script;
  for (const { 1: clause, indices } of script.code.matchAll(/\bimport\s+([^"();]*?)\s*\bfrom\s*("\s*")/gd)) {
    if (textAt(script, indices[2]) !== "vitest") continue;
    for (const [, name, alias = name] of clause.matchAll(/(\*|[\w$]+)(?:\s+as\s+([\w$]+))?/g)) {
      if (name === "*") own.push(...TEST_FUNCTIONS.map((fn) => `${alias}.${fn}`));
      else if (TEST_FUNCTIONS.includes(name)) own.push(alias);
    }
    code = code.slice(0, indices[1][0]) + blank(clause) + code.slice(indices[1][1]);
  }
  return [...new Set(own)].filter((name) => !isRebound(name.split(".")[0], code, pairs));
}

const HEAD_OF_BLOCK = /(?<![\w$.])(?:if|for|await|while|switch|catch|with)\s*$/;
const NEXT_STATEMENT = String.raw`(?<!=>\s*)(?<=[\w$")\]}>]\s*)\n\s*(?=[\w$"{!~@])`;
const ENDS_STATEMENT = new RegExp(NEXT_STATEMENT, "y");
const RETURN_TYPE = String.raw`:(?:(?!${NEXT_STATEMENT})[^;{}()=]|=>|\((?:[^()]|\([^()]*\))*\)|\{[^{}]*\})+?`;
const BODY_AFTER_PARAMETERS = new RegExp(String.raw`\s*(?:${RETURN_TYPE})?(?<=[\w$)\]}">]\s*)(?<!=>\s*)(?=\{)`, "y");

function endOfExpression(code, start, pairAt) {
  for (let i = start; i < code.length; i++) {
    if (",;)]}".includes(code[i])) return i;
    ENDS_STATEMENT.lastIndex = i;
    if (code[i] === "\n" && i > start && ENDS_STATEMENT.test(code)) return i;
    i = pairAt.get(i)?.close ?? i;
  }
  return code.length;
}

/** Every function of a source with a body: `at`, the offset of its parameters or arrow, `within`, the brackets around that, and the range of the body. */
function functionsIn(code, pairs) {
  const pairAt = new Map(pairs.map((pair) => [pair.open, pair]));
  const bodyFrom = (at, start) => pairAt.has(start) && code[start] === "{" ? { at, start, end: pairAt.get(start).close } : null;
  const withBlock = pairs.filter(({ open }) => code[open] === "(" && !HEAD_OF_BLOCK.test(code.slice(Math.max(0, open - 20), open))).map(({ open, close }) => {
    BODY_AFTER_PARAMETERS.lastIndex = close + 1;
    const found = BODY_AFTER_PARAMETERS.exec(code);
    return found && bodyFrom(open, close + 1 + found[0].length);
  });
  const arrows = [...code.matchAll(/=>\s*/g)].map(({ 0: arrow, index }) => {
    const start = index + arrow.length;
    return bodyFrom(index, start) ?? { at: index, start, end: endOfExpression(code, start, pairAt) };
  });
  const pairAround = (at) => pairs.findLast(({ open, close }) => open < at && at < close);
  return [...withBlock.filter(Boolean), ...arrows].map((found) => ({ ...found, within: pairAround(found.at) })).sort((one, other) => one.at - other.at);
}

const TEST_MODIFIERS = /(?:\s*\.\s*(only|skip|todo|concurrent|sequential|fails|each|for|skipIf|runIf))*\s*(?:<[^()]*>)?\s*/y;
const TAKES_ARGUMENTS_FIRST = new Set(["each", "for", "skipIf", "runIf"]);

/** The parentheses with the title and the callback of a call of `test` whose name ends at `at`. */
function testCallParentheses(code, at, pairAt) {
  while (at < code.length) {
    TEST_MODIFIERS.lastIndex = at;
    const [text, modifier] = TEST_MODIFIERS.exec(code);
    at += text.length;
    if (!TAKES_ARGUMENTS_FIRST.has(modifier)) return code[at] === "(" ? pairAt.get(at) : null;
    at = (code[at] === "(" ? pairAt.get(at).close : code.indexOf('"', at + 1)) + 1;
    if (!at) return null;
  }
  return null;
}

// Vitest calls the function that `waitFor` is given from a timer, so its error has no frame of the body that waits for it.
const WAIT_FOR = /(?<![\w$])waitFor\s*$/;

/**
 * Whether an offset of a source stands directly in the body of a test that Vitest's own `test` or `it` registers, or in a `waitFor`
 * callback that does. Any other function inside that body can be a cleanup that runs after it. Never true for a source whose brackets do
 * not match.
 */
function testBodies(script) {
  const { code } = script;
  const pairs = bracketPairs(code);
  const names = pairs ? vitestTestFunctions(script, pairs).map(literalPattern).join("|") : "";
  if (!names) return () => false;
  const pairAt = new Map(pairs.map((pair) => [pair.open, pair]));
  const functions = functionsIn(code, pairs);
  const calls = [...code.matchAll(new RegExp(String.raw`(?<![\w$.])(?:${names})(?![\w$])`, "g"))]
    .map(({ 0: name, index }) => testCallParentheses(code, index + name.length, pairAt)).filter(Boolean);
  const bodies = new Set(calls.map((call) => functions.find(({ within }) => within === call)).filter(Boolean));
  const functionAround = (offset) => functions.findLast(({ start, end }) => start <= offset && offset < end);
  const isWaitedFor = ({ within }) => code[within?.open] === "(" && WAIT_FOR.test(code.slice(Math.max(0, within.open - 20), within.open));
  return (offset) => {
    const own = functionAround(offset);
    return bodies.has(own) || Boolean(own && isWaitedFor(own) && bodies.has(functionAround(own.at)));
  };
}

function offsetAt(source, { line, column }) {
  const lines = source.split("\n");
  return lines.slice(0, line - 1).reduce((sum, { length }) => sum + length + 1, 0) + column - 1;
}

function readVitestReport(text) {
  const lines = String(text ?? "").split("\n");
  if (lines.pop() !== "") return null;
  try {
    const entries = lines.map((line) => JSON.parse(line));
    return entries.pop()?.end === true ? entries : null;
  } catch {
    return null;
  }
}

/** The tests of `file` in the tracker's own Vitest report (`vitestReportFlags`). Null when the report is missing or was cut off. */
export function vitestTestsOf(file, vitestReport) {
  return readVitestReport(vitestReport)?.filter((entry) => entry.file === file) ?? null;
}

const NOTHING_PROVES_IT = "so nothing shows that the test's body ran";

// From Vitest 3 on, the stack of a timeout is the place where the test or the cleanup was registered, which can be in a test's body.
const VITEST_TIMEOUT = /^(?:Test|Hook) timed out in \d+ms/;

function vitestProblem({ script, file, vitestReport, mustFail }) {
  const tests = vitestTestsOf(file, vitestReport);
  if (!tests) return `the tracker's own Vitest report is missing or not complete, ${NOTHING_PROVES_IT}`;
  if (!tests.length) return `the Vitest report holds no test of ${file ?? "the reviewer's file"}, ${NOTHING_PROVES_IT}`;
  const failed = tests.filter(({ state }) => state === "fail");
  const unfinishedHook = ({ hooks }) => Object.keys(hooks).find((hook) => hooks[hook] !== "pass");
  if (!mustFail) {
    if (failed.length) return `the Vitest report has a failed test: "${failed[0].title}"`;
    return tests.some((entry) => entry.state === "pass" && entry.fails === false && !unfinishedHook(entry)) ? null
      : `the Vitest report has no passed test, apart from tests that are expected to fail, ${NOTHING_PROVES_IT}`;
  }
  const candidates = failed.filter(({ fails }) => fails === false);
  if (!candidates.length) return `the Vitest report has no failed test, apart from tests that are expected to fail, ${NOTHING_PROVES_IT}`;
  if (!script.source) return `the test's source is not known, ${NOTHING_PROVES_IT}`;
  const [, silent] = /(\.\s*extend|\b(?:aroundEach|aroundAll|onTestFinished|onTestFailed))\b/.exec(script.code) ?? [];
  if (silent) return `the test's source uses ${silent.replace(/\s/g, "")}, whose failure Vitest does not tell from one of the body, ${NOTHING_PROVES_IT}`;
  const isInBody = testBodies(script);
  const failedInBody = ({ errors = [] }) => errors.some(({ message, frames }) => {
    const outermost = frames.findLast(({ path }) => path === file);
    return outermost && !VITEST_TIMEOUT.test(message) && isInBody(offsetAt(script.source, outermost));
  });
  if (candidates.some((entry) => !unfinishedHook(entry) && failedInBody(entry))) return null;
  const { title, hooks } = candidates[0];
  const hook = unfinishedHook({ hooks });
  return hook ? `the test "${title}" failed in its ${hook} hook, not in its body`
    : `no error of the failed test "${title}" has its outermost frame in ${file} in the body of a test that Vitest's own test or it registers, ${NOTHING_PROVES_IT}`;
}

const pathParts = (file) => file.replace(/^(?:\.\/)+/, "").split("/");
const isEndOf = (parts, file) => isDeepStrictEqual(file.split("/").slice(-parts.length), parts);

/**
 * How many parts a relative path of `file` can have in the output: as many as the longest one by which the command names the file.
 * A longer path that is also an end of the absolute one is another file, in a folder that is named like one above the checkout.
 */
function mostRelativeParts(cmd, file) {
  const named = (cmd.match(/[^\s"'=;&|()]+/g) ?? []).map((word) => word.replace(/::.*$/, "")).filter((word) => !word.startsWith("/")).map(pathParts);
  return Math.max(1, ...named.filter((parts) => isEndOf(parts, file)).map((parts) => parts.length));
}

const indentation = (line) => /^\s*/.exec(line)[0].length;
const PYTHON_HEAD = /^\s*(?:async\s+)?def\s+(\w+)/;
const PYTHON_HEAD_WITHOUT_BODY = /[:(,]\s*(?:#.*)?$/;

/**
 * The function whose body a line of a Python source belongs to. Null for a line that is only the head of a function: Hypothesis reports
 * there a call that never entered the body.
 */
function pythonFunctionAt(source, number) {
  const lines = source.split(/\r?\n/);
  if (number < 1 || number > lines.length) return null;
  const at = number - 1;
  const own = PYTHON_HEAD.exec(lines[at]);
  if (own) return PYTHON_HEAD_WITHOUT_BODY.test(lines[at]) ? null : own[1];
  let depth = indentation(lines[at]);
  for (const line of lines.slice(0, at).reverse()) {
    const isOutside = line.trim() !== "" && !/^\s*[)#]/.test(line) && indentation(line) < depth;
    if (!isOutside) continue;
    const head = PYTHON_HEAD.exec(line);
    if (head) return head[1];
    depth = indentation(line);
  }
  return null;
}

// `#[` starts an attribute. Since PHP 7.3 the closing name of a heredoc can be indented, and code can follow it on its line.
const PHP_LITERAL_OR_COMMENT = new RegExp([
  String.raw`<<<[ \t]*(["']?)([A-Za-z_\x80-\uffff][\w\x80-\uffff]*)\1\r?\n(?:[^]*?\n)??[ \t]*\2(?![\w\x80-\uffff])`,
  String.raw`"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'`,
  "`(?:\\\\[^]|[^`\\\\])*`",
  String.raw`(?:\/\/|#(?!\[))[^\n]*|\/\*[^]*?\*\/`,
].join("|"), "g");
const PHP_DECLARATION = /(?<![\w$>:\\])function\b\s*&?\s*([\w\x80-\uffff]+)\s*\(/gi;

/** Every named function of a PHP source with the braces of its body, if it has one. Null for a source whose brackets do not match. */
function phpFunctionsIn(code) {
  const pairs = bracketPairs(code);
  const pairAt = new Map(pairs?.map((pair) => [pair.open, pair]));
  return pairs && [...code.matchAll(PHP_DECLARATION)].map(({ 0: head, 1: name, index }) => {
    const afterParameters = pairAt.get(index + head.length - 1).close + 1;
    const [returnType] = /^\s*(?::[^{};]*)?/.exec(code.slice(afterParameters));
    return { name: name.toLowerCase(), body: pairAt.get(afterParameters + returnType.length) };
  });
}

/**
 * Whether a line of a PHP source lies without doubt in the body of the function `name`: the source declares that name once, and no other
 * function's body has a part of the line, apart from those inside this body.
 */
function isInPhpFunction(source, name, number) {
  const code = source.replace(PHP_LITERAL_OR_COMMENT, blank);
  const functions = phpFunctionsIn(code) ?? [];
  const [own, ...namesakes] = functions.filter((declared) => declared.name === name?.toLowerCase());
  if (!own?.body || namesakes.length) return false;
  const lineOf = (offset) => code.slice(0, offset).split("\n").length;
  const { open, close } = own.body;
  const firstStatement = open + 1 + code.slice(open + 1).search(/\S/);
  if (number < lineOf(firstStatement) || number > lineOf(close)) return false;
  return functions.every(({ body }) => !body || (open <= body.open && body.close <= close) || number < lineOf(body.open) || number > lineOf(body.close));
}

/**
 * The failed tests in an output of pytest or PHPUnit: the name in the heading, and the frames under it. A frame without a heading
 * (`--tb=line`) is left out. Only the list of failures is read: the lists of expected failures, risky and incomplete tests look the same,
 * and so can what a test printed. `code`: the function that pytest names for a frame, or whose source it prints above it; none for a
 * lambda, which can be a cleanup that runs after the body around it.
 */
function reportedFailures(output) {
  const failures = [];
  let inFailures = false, captured = false, printed;
  for (const line of normalizedOutput(output).split("\n")) {
    const section = /^=+ (.+?) =+$/.exec(line)?.[1] ?? /^There (?:was|were) \d+ (.+):$/.exec(line)?.[1] ?? /^\d+ tests? triggered \d+ (.+):$/.exec(line)?.[1];
    const heading = /^_+ (?!_ )([^\s[(]+).* _+$/.exec(line) ?? /^\d+\) (?:[^\s:]+::([^\s:(@#]+))?/.exec(line);
    if (section) [inFailures, captured] = [/^(?:FAILURES|failures?)$/.test(section), true];
    else if (/^-+ Captured .* -+$/.test(line)) captured = true;
    else if (heading) {
      if (inFailures) failures.push({ title: heading[1]?.split(".").at(-1), frames: [] });
      [captured, printed] = [!inFailures, undefined];
    }
    if (captured) continue;
    printed ??= /^[ >]\s+(?:async\s+)?def\s+(\w+)/.exec(line)?.[1];
    const [, path, number, code = printed] = /^(\S.*?):(\d+)(?::(?: in (\S+)| |$)|$)/.exec(line) ?? [];
    if (!path) continue;
    failures.at(-1)?.frames.push({ path, number: Number(number), code });
    printed = undefined;
  }
  return failures;
}

// PHPUnit prints the outermost frame last and none of its own, so the last one stands in the method that PHPUnit called. On PHP 7 one more
// follows, of the script by which Composer starts PHPUnit.
const COMPOSER_LAUNCHER = "phpvfscomposer://";

function frameProblem({ cmd, text, source, file }) {
  const isOfFile = (path) => {
    if (path.startsWith("/")) return path === file;
    const parts = pathParts(path);
    return parts.length <= mostRelativeParts(cmd, file) && isEndOf(parts, file);
  };
  const isInBody = file?.endsWith(".py")
    ? ({ title, frames }) => frames.some(({ path, number, code }) => code === title && isOfFile(path) && pythonFunctionAt(source, number) === title)
    : ({ title, frames }) => {
      const outermost = frames.findLast(({ path }) => !path.startsWith(COMPOSER_LAUNCHER));
      return Boolean(outermost) && isOfFile(outermost.path) && isInPhpFunction(source, title, outermost.number);
    };
  if (source && file && reportedFailures(text).some(isInBody)) return null;
  return `no failed test has a printed frame in its own function in ${file ?? "the reviewer's file"}: it failed before or after its body, as in setUp or a cleanup, or the output shows no frames, ${NOTHING_PROVES_IT}`;
}

/**
 * Whether a run of a reviewer's test proves that the test's body ran: null when it does, else the reason in words. A run of a runner
 * that is not known here is not judged (null).
 * @param {object} run
 * @param {string} run.cmd the command as the reviewer gave it
 * @param {string} run.text what the command printed
 * @param {string} run.source the test file's text
 * @param {string} run.file the absolute path of that file where the command ran, links resolved
 * @param {string | null} [run.report] the harness's own report of Node's test runner
 * @param {string | null} [run.vitestReport] the text of the tracker's own Vitest report (`vitestReportFlags`)
 * @param {string} run.phase `validate` for a test that has to fail; any other for one that has to pass
 * @returns {string | null}
 */
export function bodyProof({ cmd, text, source, file, report, vitestReport, phase }) {
  cmd = String(cmd ?? "");
  text = normalizedOutput(text);
  const mustFail = phase === "validate";
  if (isJestRun(cmd, text)) return "a test that runs with Jest is not credited: its output does not prove that the test's body ran";
  const script = readScript(source);
  const namesVitest = NAMES_VITEST.test(cmd);
  const namesPytestOrPhpunit = NAMES_PYTEST_OR_PHPUNIT.test(cmd);
  if (!namesVitest && !namesPytestOrPhpunit && (report || isNodeRun(cmd) || (importsFrom(script, "node:test") && !importsFrom(script, "vitest")))) return null;
  if (namesVitest || VITEST_SUMMARY_ROWS.test(text) || text.includes("numTotalTests") || importsFrom(script, "vitest"))
    return vitestProblem({ script, file, vitestReport, mustFail });
  const closings = closingLines(text);
  if (closings && !closings.agree) return "the closing lines of pytest or PHPUnit in the output disagree, so no test is counted";
  return mustFail && (closings || namesPytestOrPhpunit) ? frameProblem({ cmd, text, source, file }) : null;
}
