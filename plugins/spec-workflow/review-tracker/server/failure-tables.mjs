import MarkdownIt from "markdown-it";
import { pinLines } from "./contract.mjs";

const MD = new MarkdownIt({ html: true });
const CASES = ["lost", "late", "repeated", "after a switch"];
const COLUMNS = ["case", "possible", "expected result", "pin or reason"];
const MONEY_LINE_RE = /^\s*moves money or ownership\s*:\s*(.*?)\s*$/i;
const NONE_LINE_RE = /^\s*none\s*:(.*)$/i;
const CELL_WORD_RE = /[^\s,;()[\]]+/g;
const PIN_LIKE_RE = /P-\d/i;

const hasWords = (text) => /[\p{L}\p{N}]/u.test(text);
const wordsOf = (text) => text.match(CELL_WORD_RE) ?? [];
const hasReason = (text) => wordsOf(text).some((word) => !PIN_LIKE_RE.test(word) && hasWords(word));

function linesOf(inline) {
  const lines = [{ text: "" }];
  for (const { type, content } of inline.children) {
    if (type === "softbreak" || type === "hardbreak") lines.push({ text: "" });
    else if ((type === "text" || type === "code_inline") && content) {
      const line = lines.at(-1);
      line.startsAsText ??= type === "text";
      line.text += content;
    }
  }
  return lines;
}

const textOf = (inline) => linesOf(inline).map((line) => line.text).join(" ").trim();

function unquotedTokens(text) {
  let depth = 0;
  return MD.parse(String(text ?? ""), {}).filter((token) => {
    if (token.type === "blockquote_open") depth += 1;
    const isQuoted = depth > 0;
    if (token.type === "blockquote_close") depth -= 1;
    return !isQuoted;
  });
}

const isHeading = (token, ...tags) => token.type === "heading_open" && token.level === 0 && tags.includes(token.tag);

function sectionsNamed(tokens, title) {
  const found = [];
  let open = null;
  tokens.forEach((token, i) => {
    if (isHeading(token, "h1", "h2")) open = null;
    if (open) open.push(token);
    if (isHeading(token, "h2") && textOf(tokens[i + 1]).toLowerCase() === title) found.push((open = []));
  });
  return found;
}

function moneyAnswerOf(tokens) {
  const values = sectionsNamed(tokens, "stakes")
    .flatMap((section) => section.filter((_, i) => section[i - 1]?.type === "paragraph_open"))
    .flatMap(linesOf)
    .map((line) => MONEY_LINE_RE.exec(line.text)?.[1].toLowerCase())
    .filter((value) => value !== undefined);
  if (!values.length) return null;
  const [first] = values;
  if ((first === "yes" || first === "no") && values.every((value) => value === first)) return first;
  return `Stakes: "Moves money or ownership" has to say yes or no once, not ${values.map((value) => `"${value}"`).join(" and ")}`;
}

/**
 * The plan's answer to `Moves money or ownership:` in its `## Stakes` section: "yes", "no", null when the line is absent, or
 * else the text of the problem with what the line says. Quotes, code blocks, tables and headings give no answer.
 */
export function moneyAnswer(text) {
  return moneyAnswerOf(unquotedTokens(text));
}

const isNoneLine = ({ text, startsAsText }) => startsAsText && hasReason(NONE_LINE_RE.exec(text)?.[1] ?? "");

function readFailureTables(section) {
  const calls = [];
  let call = null;
  let row = null;
  let isNone = false;
  let hasTableWithoutCall = false;
  section.forEach((token, i) => {
    if (isHeading(token, "h3")) calls.push((call = { name: textOf(section[i + 1]), tables: [] }));
    else if (token.type === "table_open") {
      if (call) call.tables.push([]);
      else hasTableWithoutCall = true;
    } else if (token.type === "tr_open") row = [];
    else if (token.type === "th_open" || token.type === "td_open") row.push(textOf(section[i + 1]));
    else if (token.type === "tr_close") call?.tables.at(-1).push(row);
    else if (token.type === "paragraph_open" && !call) isNone ||= linesOf(section[i + 1]).some(isNoneLine);
  });
  return { calls, isNone, hasTableWithoutCall };
}

function rowProblems({ possible, "expected result": expected, "pin or reason": pinOrReason }, pins) {
  const answer = possible.toLowerCase();
  if (answer === "no") return hasReason(pinOrReason) ? [] : ["is not possible but gives no reason"];
  if (answer !== "yes") return [`has "${possible}" as Possible, which is neither yes nor no`];
  const problems = hasWords(expected) ? [] : ["is possible but has no expected result"];
  const named = wordsOf(pinOrReason)
    .filter((word) => PIN_LIKE_RE.test(word))
    .map((word) => word.replace(/[.:]+$/, "").toUpperCase());
  if (!named.length) problems.push("is possible but names no pin");
  for (const id of named) if (!pins.has(id)) problems.push(`names pin ${id}, which is not in ## Pins`);
  return problems;
}

function callProblems({ name, tables }, pins) {
  const problems = [];
  const report = (problem) => problems.push(`failure table "${name}"${problem}`);
  const reportRow = (row, problem) => report(`, row "${row}": ${problem}`);
  if (tables.length > 1) report(": the call has more than one table");
  const [header = [], ...rows] = tables[0] ?? [];
  const columns = header.map((column) => column.toLowerCase());
  const absent = tables.length ? COLUMNS.filter((column) => !columns.includes(column)) : [];
  if (absent.length) {
    report(`: no column headed ${absent.map((column) => `"${column}"`).join(", ")}`);
    return problems;
  }
  const seen = new Set();
  for (const texts of rows) {
    const cells = Object.fromEntries(COLUMNS.map((column) => [column, texts[columns.indexOf(column)]]));
    const row = cells.case.toLowerCase();
    if (!CASES.includes(row)) {
      reportRow(cells.case, `unknown case, expected ${CASES.join(", ")}`);
      continue;
    }
    if (seen.has(row)) reportRow(row, "repeated row");
    seen.add(row);
    for (const problem of rowProblems(cells, pins)) reportRow(row, problem);
  }
  for (const row of CASES) if (!seen.has(row)) reportRow(row, "missing");
  return problems;
}

function headingProblems(calls) {
  const names = calls.map((call) => call.name.toLowerCase());
  const unnamed = names.includes("") ? ["Failure tables: a ### heading names no call"] : [];
  const repeated = new Set(names.filter((name, i) => name && names.indexOf(name) !== i));
  return [...unnamed, ...[...repeated].map((name) => `failure table "${name}": the call has more than one ### heading`)];
}

/**
 * What the failure tables of a plan that moves money or ownership lack. Empty for a plan whose Stakes answer "no" or say
 * nothing about it.
 * @param {string} planText
 * @returns {string[]}
 */
export function failureTableProblems(planText) {
  const tokens = unquotedTokens(planText);
  const answer = moneyAnswerOf(tokens);
  if (answer === null || answer === "no") return [];
  const problems = answer === "yes" ? [] : [answer];
  const sections = sectionsNamed(tokens, "failure tables");
  if (!sections.length) return [...problems, "no ## Failure tables section"];
  if (sections.length > 1) problems.push("more than one ## Failure tables section");
  const { calls, isNone, hasTableWithoutCall } = readFailureTables(sections.flat());
  if (hasTableWithoutCall) problems.push("Failure tables: a table stands under no ### heading that names its call");
  if (isNone && calls.length) problems.push('Failure tables: a "None:" line stands beside calls');
  if (!isNone && !calls.length && !hasTableWithoutCall) problems.push('Failure tables: no table and no "None: <reason>" line');
  const pins = new Set(pinLines(planText).map((pin) => pin.id));
  return [...problems, ...headingProblems(calls), ...calls.flatMap((call) => callProblems(call, pins))];
}
