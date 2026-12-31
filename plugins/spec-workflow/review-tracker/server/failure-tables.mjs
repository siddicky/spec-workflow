import MarkdownIt from "markdown-it";
import { pinLines } from "./contract.mjs";

const MD = new MarkdownIt({ html: true });
const CASES = ["lost", "late", "repeated", "after a switch"];
const MONEY_LINE_RE = /^\s*moves money or ownership\s*:\s*(.*?)\s*$/i;
const NONE_LINE_RE = /^\s*none\s*:(.*)$/i;
const PIN_REFERENCE_RE = /P-\d+(?:\.\w+)+/gi;

const hasWords = (text) => /[\p{L}\p{N}]/u.test(text ?? "");

const readableText = (inline) =>
  inline.children
    .map((child) => (child.type === "text" || child.type === "code_inline" ? child.content : /break$/.test(child.type) ? "\n" : ""))
    .join("");

function sectionsNamed(tokens, title) {
  const found = [];
  let open = null;
  tokens.forEach((token, i) => {
    const isBoundary = token.type === "heading_open" && token.level === 0 && (token.markup === "#" || token.markup === "##");
    if (isBoundary) open = null;
    if (open) open.push(token);
    if (isBoundary && token.markup === "##" && readableText(tokens[i + 1]).trim().toLowerCase() === title) found.push((open = []));
  });
  return found;
}

function moneyAnswerOf(tokens) {
  const values = sectionsNamed(tokens, "stakes")
    .flat()
    .filter((token) => token.type === "inline")
    .flatMap((token) => readableText(token).split("\n"))
    .map((line) => MONEY_LINE_RE.exec(line)?.[1].toLowerCase())
    .filter((value) => value !== undefined);
  if (!values.length) return null;
  const [first] = values;
  if ((first === "yes" || first === "no") && values.every((value) => value === first)) return first;
  return `Stakes: "Moves money or ownership" has to say yes or no once, not ${values.map((value) => `"${value}"`).join(" and ")}`;
}

/**
 * The plan's answer to `Moves money or ownership:` in its `## Stakes` section: "yes", "no", null when the line is absent, or
 * else the text of the problem with what the line says.
 */
export function moneyAnswer(text) {
  return moneyAnswerOf(MD.parse(String(text ?? ""), {}));
}

function readFailureTables(sections) {
  const calls = [];
  let isNone = false;
  let hasTableWithoutCall = false;
  for (const tokens of sections) {
    let call = null;
    let cells = null;
    tokens.forEach((token, i) => {
      if (token.type === "heading_open" && token.tag === "h3") calls.push((call = { name: readableText(tokens[i + 1]).trim(), rows: [] }));
      else if (token.type === "table_open") hasTableWithoutCall ||= !call;
      else if (token.type === "tr_open") cells = [];
      else if (token.type === "td_open") cells.push(readableText(tokens[i + 1]).trim());
      else if (token.type === "tr_close" && cells.length) call?.rows.push(cells);
      else if (token.type === "paragraph_open" && !call) {
        isNone ||= readableText(tokens[i + 1]).split("\n").some((line) => hasWords(NONE_LINE_RE.exec(line)?.[1]));
      }
    });
  }
  return { calls, isNone, hasTableWithoutCall };
}

function rowProblems([, possible = "", expected = "", pinOrReason = ""], pins) {
  const answer = possible.toLowerCase();
  if (answer === "no") return hasWords(pinOrReason) ? [] : ["is not possible but gives no reason"];
  if (answer !== "yes") return [`has "${possible}" as Possible, which is neither yes nor no`];
  const problems = hasWords(expected) ? [] : ["is possible but has no expected result"];
  const named = (pinOrReason.match(PIN_REFERENCE_RE) ?? []).map((id) => id.toUpperCase());
  if (!named.length) problems.push("is possible but names no pin");
  for (const id of named) if (!pins.has(id)) problems.push(`names pin ${id}, which is not in ## Pins`);
  return problems;
}

function callProblems({ name, rows }, pins) {
  const problems = [];
  const seen = new Set();
  const report = (row, problem) => problems.push(`failure table "${name}", row "${row}": ${problem}`);
  for (const cells of rows) {
    const row = cells[0].toLowerCase();
    if (!CASES.includes(row)) {
      report(cells[0], `unknown case, expected ${CASES.join(", ")}`);
      continue;
    }
    if (seen.has(row)) report(row, "repeated row");
    seen.add(row);
    for (const problem of rowProblems(cells, pins)) report(row, problem);
  }
  for (const row of CASES) if (!seen.has(row)) report(row, "missing");
  return problems;
}

/**
 * What the failure tables of a plan that moves money or ownership lack. Empty for a plan whose Stakes answer "no" or say
 * nothing about it.
 * @param {string} planText
 * @returns {string[]}
 */
export function failureTableProblems(planText) {
  const tokens = MD.parse(String(planText ?? ""), {});
  const answer = moneyAnswerOf(tokens);
  if (answer === null || answer === "no") return [];
  const problems = answer === "yes" ? [] : [answer];
  const sections = sectionsNamed(tokens, "failure tables");
  if (!sections.length) return [...problems, "no ## Failure tables section"];
  const { calls, isNone, hasTableWithoutCall } = readFailureTables(sections);
  if (hasTableWithoutCall) problems.push("Failure tables: a table stands under no ### heading that names its call");
  else if (!calls.length && !isNone) problems.push('Failure tables: no table and no "None: <reason>" line');
  const pins = new Set(pinLines(planText).map((pin) => pin.id));
  return [...problems, ...calls.flatMap((call) => callProblems(call, pins))];
}
