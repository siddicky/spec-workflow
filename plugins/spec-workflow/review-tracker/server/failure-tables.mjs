import MarkdownIt from "markdown-it";
import { pinLines } from "./contract.mjs";

const MD = new MarkdownIt({ html: true });
const CASES = ["lost", "late", "repeated", "after a switch"];
const COLUMNS = ["case", "possible", "expected result", "pin or reason"];
const MONEY_LINE_RE = /^moves money or ownership\s*:(.*)$/i;
const NONE_PARAGRAPH_RE = /^none\s*:([\s\S]*)$/i;
const SOURCE_LINE_END_RE = /\r\n?|\n/;
const CELL_WORD_RE = /[^\s,;()[\]`*_]+/g;
const PIN_LIKE_RE = /P-\d/i;

const hasContent = (text) => /[\p{L}\p{N}]/u.test(text);
const wordsOf = (text) => text.match(CELL_WORD_RE) ?? [];
const hasReason = (text) => wordsOf(text).some((word) => !PIN_LIKE_RE.test(word) && /\p{L}/u.test(word));

const isHeading = (token, ...tags) => token.type === "heading_open" && token.level === 0 && tags.includes(token.tag);

function sectionsNamed(tokens, title) {
  const bounds = tokens.flatMap((token, i) => (isHeading(token, "h1", "h2") ? [i] : []));
  return bounds.flatMap((start, n) => {
    if (tokens[start].tag !== "h2" || tokens[start + 1].content.toLowerCase() !== title) return [];
    const end = bounds[n + 1];
    return [{ tokens: tokens.slice(start + 3, end), from: tokens[start].map[1], to: tokens[end]?.map[0] }];
  });
}

const sourceOf = (inline) =>
  inline.children
    .map(({ type, content, markup }) => {
      if (type === "softbreak" || type === "hardbreak") return "\n";
      if (type === "code_inline") return `${markup}${content}${markup}`;
      return content || markup;
    })
    .join("");

function stakesLines({ tokens }) {
  let block;
  return tokens.flatMap((token, i) => {
    if (token.level === 0) block = token.type;
    const isOwn = token.type === "paragraph_open" && (token.level === 0 || (token.level === 2 && block === "bullet_list_open"));
    return isOwn ? sourceOf(tokens[i + 1]).split("\n") : [];
  });
}

function moneyAnswerOf(tokens) {
  const values = sectionsNamed(tokens, "stakes")
    .flatMap(stakesLines)
    .flatMap((line) => MONEY_LINE_RE.exec(line)?.[1].trim().toLowerCase() ?? []);
  if (!values.length) return null;
  const [first] = values;
  if ((first === "yes" || first === "no") && values.every((value) => value === first)) return first;
  return `Stakes: "Moves money or ownership" has to say yes or no once, not ${values.map((value) => `"${value}"`).join(" and ")}`;
}

/**
 * The plan's answer to `Moves money or ownership:` in its `## Stakes` section: "yes", "no", null when no paragraph or
 * first-level list item has that line, or else the text of the problem with what the line says.
 */
export function moneyAnswer(text) {
  return moneyAnswerOf(MD.parse(String(text ?? ""), {}));
}

function readSection({ tokens }) {
  const calls = [];
  const noneReasons = [];
  let table = null;
  tokens.forEach((token, i) => {
    if (isHeading(token, "h3")) calls.push({ name: tokens[i + 1].content, tables: [] });
    else if (token.type === "table_open" && token.level === 0) calls.at(-1)?.tables.push((table = []));
    else if (token.type === "table_close") table = null;
    else if (token.type === "tr_open") table?.push([]);
    else if (token.type === "inline") table?.at(-1).push(token.content);
    else if (token.type === "paragraph_open" && token.level === 0) {
      const none = NONE_PARAGRAPH_RE.exec(tokens[i + 1].content);
      if (none) noneReasons.push(none[1]);
    }
  });
  return { calls, noneReasons };
}

function rowProblems({ possible, "expected result": expected, "pin or reason": pinOrReason }, pins) {
  const answer = possible.toLowerCase();
  if (answer === "no") return hasReason(pinOrReason) ? [] : ["is not possible but gives no reason"];
  if (answer !== "yes") return [`has "${possible}" as Possible, which is neither yes nor no`];
  const problems = hasContent(expected) ? [] : ["is possible but has no expected result"];
  const named = wordsOf(pinOrReason)
    .filter((word) => PIN_LIKE_RE.test(word))
    .map((word) => word.replace(/[.:]+$/, "").toUpperCase());
  if (!named.length) problems.push("is possible but names no pin");
  for (const id of named) if (!pins.has(id)) problems.push(`names pin ${id}, which is not in ## Pins`);
  return problems;
}

function callProblems({ name, tables }, pins) {
  const [header = [], ...rows] = tables[0] ?? [];
  const columns = header.map((column) => column.toLowerCase());
  const isWellFormed = tables.length === 1 && columns.length === COLUMNS.length && COLUMNS.every((column) => columns.includes(column));
  if (!isWellFormed) {
    return [`failure table "${name}": needs exactly one table with the columns ${COLUMNS.join(", ")} and the rows ${CASES.join(", ")}`];
  }
  const problems = [];
  const report = (row, problem) => problems.push(`failure table "${name}", row "${row}": ${problem}`);
  const seen = new Set();
  for (const texts of rows) {
    const cells = Object.fromEntries(columns.map((column, i) => [column, texts[i]]));
    const row = cells.case.toLowerCase();
    if (!CASES.includes(row)) {
      report(cells.case, `unknown case, expected ${CASES.join(", ")}`);
      continue;
    }
    if (seen.has(row)) report(row, "repeated row");
    seen.add(row);
    for (const problem of rowProblems(cells, pins)) report(row, problem);
  }
  for (const row of CASES) if (!seen.has(row)) report(row, "missing");
  return problems;
}

function nameProblems(calls) {
  const names = calls.map((call) => call.name.toLowerCase());
  const unnamed = names.includes("") ? ["Failure tables: a ### heading names no call"] : [];
  const repeated = new Set(names.filter((name, i) => name && names.indexOf(name) !== i));
  return [...unnamed, ...[...repeated].map((name) => `failure table "${name}": the call has more than one ### heading`)];
}

function declaredPins(tokens, planText) {
  const lines = planText.split(SOURCE_LINE_END_RE);
  const pins = sectionsNamed(tokens, "pins").flatMap(({ from, to }) => pinLines(["## Pins", ...lines.slice(from, to)].join("\n")));
  return new Set(pins.map((pin) => pin.id));
}

/**
 * What the failure tables of a plan that moves money or ownership lack. Empty for a plan whose Stakes answer "no" or say
 * nothing about it.
 * @param {string} planText
 * @returns {string[]}
 */
export function failureTableProblems(planText) {
  const text = String(planText ?? "");
  const tokens = MD.parse(text, {});
  const answer = moneyAnswerOf(tokens);
  if (answer === null || answer === "no") return [];
  const problems = answer === "yes" ? [] : [answer];
  const sections = sectionsNamed(tokens, "failure tables");
  if (!sections.length) return [...problems, "no ## Failure tables section"];
  const read = sections.map(readSection);
  const calls = read.flatMap((section) => section.calls);
  const noneReasons = read.flatMap((section) => section.noneReasons);
  if (calls.length && noneReasons.length) problems.push('Failure tables: a "None:" line stands beside calls');
  if (!calls.length && !noneReasons.some(hasReason)) problems.push('Failure tables: no table and no "None: <reason>" line');
  const pins = declaredPins(tokens, text);
  return [...problems, ...nameProblems(calls), ...calls.flatMap((call) => callProblems(call, pins))];
}
