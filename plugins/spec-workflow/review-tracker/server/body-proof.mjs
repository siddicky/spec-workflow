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

const STRING_OR_COMMENT = /"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'|`(?:\\[^]|[^`\\])*`|\/\/[^\n]*|\/\*[^]*?\*\//g;

/** JavaScript without its comments, each string replaced by its index in `strings` between double quotes. */
function readScript(source) {
  const strings = [];
  const code = String(source ?? "").replace(STRING_OR_COMMENT, (token) => (token.startsWith("/") ? " " : `"${strings.push(token.slice(1, -1)) - 1}"`));
  return { code, strings };
}

function importsFrom({ code, strings }, module) {
  return [...code.matchAll(/\b(?:from|import|require)\s*\(?\s*"(\d+)"/g)].some(([, index]) => strings[index] === module);
}

const TEST_FUNCTIONS = ["test", "it"];

/** The names under which a source has Vitest's own `test` and `it`: imported from `vitest`, or global when nothing else takes the name. */
function vitestTestFunctions({ code, strings }) {
  const own = [];
  const taken = new Set();
  for (const [, clause, module] of code.matchAll(/\bimport\s+([^"();]*?)\s*\bfrom\s*"(\d+)"/g)) {
    for (const [, name, alias = name] of clause.matchAll(/(\*|[\w$]+)(?:\s+as\s+([\w$]+))?/g)) {
      if (strings[module] !== "vitest") taken.add(alias);
      else if (name === "*") own.push(...TEST_FUNCTIONS.map((fn) => `${alias}.${fn}`));
      else if (TEST_FUNCTIONS.includes(name)) own.push(alias);
    }
  }
  for (const [, declared] of code.matchAll(/\b(?:const|let|var|function|class)\s+(\{[^}]*\}|[\w$]+)/g))
    for (const [name] of declared.matchAll(/[\w$]+/g)) taken.add(name);
  return [...new Set([...own, ...TEST_FUNCTIONS])].filter((name) => !taken.has(name));
}

function afterGroup(code, at) {
  let depth = 0;
  for (let i = at; i < code.length; i++) {
    if ("([{".includes(code[i])) depth++;
    else if (")]}".includes(code[i]) && --depth === 0) return i + 1;
  }
  return code.length;
}

const literalPattern = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
const TITLE_PLACEHOLDER = /\\[^]|\$\{[^}]*\}|%[a-zA-Z#$%]|\$[\w.]+/;
const ANY_TITLE = /^/;
const WITH_ARGUMENTS_FIRST = /\.\s*(?:each|for|skipIf|runIf)\s*$/;

/** A pattern per call of Vitest's own `test` or `it` in a source, for the titles that this call can give its tests. */
function registeredTitles(script) {
  const { code, strings } = script;
  const names = vitestTestFunctions(script).map(literalPattern).join("|");
  if (!names) return [];
  const calls = code.matchAll(new RegExp(String.raw`(?<![\w$.])(?:${names})((?:\s*\.\s*\w+)*)\s*(?:<[^()]*>)?\s*(?=[("])`, "g"));
  return [...calls].map(({ 0: call, 1: modifiers, index }) => {
    let at = index + call.length;
    if (WITH_ARGUMENTS_FIRST.test(modifiers)) at = code[at] === "(" ? afterGroup(code, at) : code.indexOf('"', at + 1) + 1;
    const [, title] = /^\s*\(\s*"(\d+)"\s*[,)]/.exec(code.slice(at)) ?? [];
    return title === undefined ? ANY_TITLE : new RegExp(`^${strings[title].split(TITLE_PLACEHOLDER).map(literalPattern).join("[^]*")}$`);
  });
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

function vitestProblem({ source, script, file, vitestReport, mustFail }) {
  const tests = vitestTestsOf(file, vitestReport);
  if (!tests) return `the tracker's own Vitest report is missing or not complete, ${NOTHING_PROVES_IT}`;
  if (!tests.length) return `the Vitest report holds no test of ${file ?? "the reviewer's file"}, ${NOTHING_PROVES_IT}`;
  const failed = tests.filter(({ state }) => state === "fail");
  if (!mustFail) {
    if (failed.length) return `the Vitest report has a failed test: "${failed[0].title}"`;
    return tests.some(({ state }) => state === "pass") ? null : `the Vitest report has no passed test, ${NOTHING_PROVES_IT}`;
  }
  if (!failed.length) return `the Vitest report has no failed test, ${NOTHING_PROVES_IT}`;
  if (!source) return `the test's source is not known, ${NOTHING_PROVES_IT}`;
  const [, silent] = /(\.\s*extend|\baroundEach|\baroundAll)\b/.exec(script.code) ?? [];
  if (silent) return `the test's source uses ${silent.replace(/\s/g, "")}, whose failure Vitest does not tell from one of the body, ${NOTHING_PROVES_IT}`;
  const titles = registeredTitles(script);
  const registered = failed.filter(({ title }) => titles.some((pattern) => pattern.test(title)));
  if (!registered.length) return `the source does not register the failed test "${failed[0].title}" with Vitest's own test or it, ${NOTHING_PROVES_IT}`;
  const hooks = ({ hooks: states }) => Object.entries(states).filter(([, state]) => state !== "pass");
  const reachedBody = ({ repeats, ...test }) => !repeats && !hooks(test).length;
  if (registered.some(reachedBody)) return null;
  const [first] = registered;
  const [[hook] = []] = hooks(first);
  return hook ? `the test "${first.title}" failed in its ${hook} hook, not in its body` : `the test "${first.title}" is repeated, and Vitest reports the hooks of its last run only, ${NOTHING_PROVES_IT}`;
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
const PHP_HEAD = /\bfunction\s+&?\s*([^\s(]+)\s*\(/g;
const PHP_HEAD_WITHOUT_BODY = /^[^{]*\{?\s*$/;

function pythonFunctionAt(lines, at) {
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

function phpFunctionAt(lines, at) {
  const headAt = lines.findLastIndex((line, i) => i <= at && line.search(PHP_HEAD) >= 0);
  const head = [...(lines[headAt] ?? "").matchAll(PHP_HEAD)].at(-1);
  if (!head || (headAt === at && PHP_HEAD_WITHOUT_BODY.test(lines[at].slice(head.index)))) return null;
  return head[1];
}

/**
 * The function whose body the line `number` of a Python or PHP source belongs to. Null for a line that is only the head of a function:
 * Hypothesis and PHP report there a call that never entered the body.
 */
function functionAt({ source, file }, number) {
  const lines = source.split(/\r?\n/);
  if (number < 1 || number > lines.length) return null;
  return (file.endsWith(".py") ? pythonFunctionAt : phpFunctionAt)(lines, number - 1);
}

/**
 * The frames that pytest and PHPUnit print for their failed tests, each with the functions that it can prove: the one its heading
 * names, or without headings (`--tb=line`) the ones of pytest's `FAILED` rows. Only the list of failures is read: the lists of
 * expected failures, risky and incomplete tests look the same, and so can what a test printed.
 */
function failureFrames(output) {
  const rows = [];
  const frames = [];
  let inFailures = true, title = null, captured = false;
  for (const line of normalizedOutput(output).split("\n")) {
    const section = /^=+ (.+?) =+$/.exec(line)?.[1] ?? /^There (?:was|were) \d+ (.+):$/.exec(line)?.[1] ?? /^\d+ tests? triggered \d+ (.+):$/.exec(line)?.[1];
    const heading = /^_+ (?!_ )([^\s[(]+).* _+$/.exec(line) ?? /^\d+\) (?:[^\s:]+::([^\s:(@#]+))?/.exec(line);
    if (section) [inFailures, title, captured] = [/^(?:FAILURES|failures?)$/.test(section), null, false];
    else if (/^-+ Captured .* -+$/.test(line)) captured = true;
    else if (heading) [title, captured] = [heading[1]?.split(".").at(-1) ?? null, false];
    const [, row] = /^FAILED .*?::([^\s[]+)/.exec(line) ?? [];
    if (row) rows.push(row.split("::").at(-1));
    const [, path, number] = /^(\S.*?):(\d+)(?::(?: |$)|$)/.exec(line) ?? [];
    if (path && inFailures && !captured) frames.push({ path, number: Number(number), title });
  }
  return frames.map(({ title: own, ...frame }) => ({ ...frame, functions: own ? [own] : rows }));
}

function frameProblem({ cmd, text, source, file }) {
  const isOfFile = (path) => {
    if (path.startsWith("/")) return path === file;
    const parts = pathParts(path);
    return parts.length <= mostRelativeParts(cmd, file) && isEndOf(parts, file);
  };
  const isProof = ({ path, number, functions }) => isOfFile(path) && functions.includes(functionAt({ source, file }, number));
  if (source && file && failureFrames(text).some(isProof)) return null;
  return `no failed test has a printed frame in its own function in ${file ?? "the reviewer's file"}: it failed before its body, as in setUp, or the output shows no frames, ${NOTHING_PROVES_IT}`;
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
    return vitestProblem({ source, script, file, vitestReport, mustFail });
  const closings = closingLines(text);
  if (closings && !closings.agree) return "the closing lines of pytest or PHPUnit in the output disagree, so no test is counted";
  return mustFail && (closings || namesPytestOrPhpunit) ? frameProblem({ cmd, text, source, file }) : null;
}
