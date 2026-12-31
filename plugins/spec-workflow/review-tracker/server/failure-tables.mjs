import MarkdownIt from "markdown-it";
import { pinLines } from "./contract.mjs";

const MD = new MarkdownIt({ html: true });
const CASES = ["lost", "late", "repeated", "after a switch"];
const COLUMNS = ["case", "possible", "expected result", "pin or reason"];
const MONEY_LINE_RE = /^moves money or ownership:([\s\S]*)$/i;
const DECLARES_PIN_RE = /^P-\d+\.\d+/i;
const WHOLE_PIN_ID_RE = /^P-\d+\.\d+(?=[\s:[]|$)/i;
const PIN_ID_RE = /^P-\d+\.\d+$/i;
const NONE_LINE_RE = /^none\s*:/i;
const SOURCE_LINE_END_RE = /\r\n?|\n/;
const PLACEHOLDER_RE = /^\s*(?:tbd|todo|n\/a)[.:]?\s*$/i;
const UNREADABLE = new Set(["html_inline", "image", "link_open"]);

const isPlaceholder = (text) => PLACEHOLDER_RE.test(text);
const hasContent = (text) => /[\p{L}\p{N}]/u.test(text) && !isPlaceholder(text);
const partsOf = (text) => text.split(/[\s,]+/).filter(Boolean);
const hasReason = (text) => !isPlaceholder(text) && partsOf(text).some((part) => !/P-\d/i.test(part) && /\p{L}/u.test(part));

const contentOf = (children) => children.map((child) => child.content).join("").trim();
const visibleText = (children) => (children.some((child) => UNREADABLE.has(child.type)) ? null : contentOf(children));

const isHeading = (token, ...tags) => token.type === "heading_open" && token.level === 0 && tags.includes(token.tag);

function sectionsNamed(tokens, title) {
  const bounds = tokens.flatMap((token, i) => (isHeading(token, "h1", "h2") ? [i] : []));
  return bounds.flatMap((start, n) =>
    tokens[start].tag === "h2" && visibleText(tokens[start + 1].children)?.toLowerCase() === title ? [tokens.slice(start + 3, bounds[n + 1])] : [],
  );
}

function sourceLines(children) {
  const lines = [[]];
  for (const child of children) {
    if (child.type === "softbreak" || child.type === "hardbreak") lines.push([]);
    else lines.at(-1).push(child);
  }
  return lines;
}

const ownLines = (section) =>
  section.flatMap(({ type, level }, i) => {
    if (type === "paragraph_open" && level === 0) return sourceLines(section[i + 1].children);
    if (type === "list_item_open" && level === 1 && section[i + 1].type === "paragraph_open") {
      return sourceLines(section[i + 2].children).slice(0, 1);
    }
    return [];
  });

const declarationsIn = (section, declaration) =>
  ownLines(section)
    .filter(([first]) => first?.type === "text" && declaration.test(first.content))
    .map(contentOf);

function moneyAnswerOf(tokens) {
  const values = sectionsNamed(tokens, "stakes")
    .flatMap((section) => declarationsIn(section, MONEY_LINE_RE))
    .map((line) => MONEY_LINE_RE.exec(line)[1].trim().toLowerCase());
  if (!values.length) return null;
  const [first] = values;
  if ((first === "yes" || first === "no") && values.every((value) => value === first)) return first;
  return `Stakes: "Moves money or ownership" has to say yes or no once, not ${values.map((value) => `"${value}"`).join(" and ")}`;
}

function parsePlan(planText) {
  const text = String(planText ?? "");
  return { tokens: MD.parse(text, {}), lines: text.split(SOURCE_LINE_END_RE) };
}

/**
 * The plan's answer to `Moves money or ownership:` in its `## Stakes` section: "yes", "no", null when no paragraph or
 * first-level list item has that line, or else the text of the problem with what the line says.
 */
export function moneyAnswer(text) {
  return moneyAnswerOf(parsePlan(text).tokens);
}

function readTables(section, lines) {
  const calls = [];
  const noneLines = [];
  let looseTables = 0;
  let table = null;
  section.forEach((token, i) => {
    if (isHeading(token, "h3")) {
      const heading = section[i + 1];
      calls.push({ name: visibleText(heading.children), source: heading.content, tables: [] });
    } else if (token.type === "table_open" && token.level === 0) {
      table = [];
      if (calls.length) calls.at(-1).tables.push(table);
      else looseTables += 1;
    } else if (token.type === "table_close") table = null;
    else if (token.type === "tr_open") table?.push([]);
    else if (token.type === "inline") table?.at(-1).push({ text: visibleText(token.children), source: token.content });
    else if (token.type === "paragraph_open" && token.level === 0 && NONE_LINE_RE.test(section[i + 1].content)) {
      const [{ children }] = MD.parseInline(lines[token.map[0]].trim(), {});
      noneLines.push(visibleText(children));
    }
  });
  return { calls, noneLines, looseTables };
}

function rowProblems({ possible, "expected result": expected, "pin or reason": pinOrReason }, pins) {
  const answer = possible.toLowerCase();
  if (answer === "no") return hasReason(pinOrReason) ? [] : ["is not possible but gives no reason"];
  if (answer !== "yes") return [`has "${possible}" as Possible, which is neither yes nor no`];
  const problems = hasContent(expected) ? [] : ["is possible but has no expected result"];
  const named = partsOf(pinOrReason);
  if (!named.length) problems.push("is possible but names no pin");
  for (const part of named) {
    if (!PIN_ID_RE.test(part)) problems.push(`has "${part}" in the pin cell, which is not a pin id`);
    else if (!pins.has(part.toUpperCase())) problems.push(`names pin ${part}, which is not in ## Pins`);
  }
  return problems;
}

function callProblems({ name, source, tables }, pins) {
  const call = name ?? source;
  const [header = [], ...rows] = tables[0] ?? [];
  const columns = header.map((cell) => cell.text?.toLowerCase());
  const isWellFormed = tables.length === 1 && columns.length === COLUMNS.length && COLUMNS.every((column) => columns.includes(column));
  if (!isWellFormed) {
    return [`failure table "${call}": needs exactly one table with the columns ${COLUMNS.join(", ")} and the rows ${CASES.join(", ")}`];
  }
  const problems = [];
  const report = (row, problem) => problems.push(`failure table "${call}", row "${row}": ${problem}`);
  const seen = new Set();
  for (const row of rows) {
    const cells = Object.fromEntries(columns.map((column, i) => [column, row[i]]));
    const id = cells.case.text?.toLowerCase();
    if (!CASES.includes(id)) {
      report(cells.case.source, `unknown case, expected ${CASES.join(", ")}`);
      continue;
    }
    if (seen.has(id)) report(id, "repeated row");
    seen.add(id);
    const unreadable = columns.filter((column) => cells[column].text === null);
    const found = unreadable.length
      ? unreadable.map((column) => `the ${column} cell needs plain text`)
      : rowProblems(Object.fromEntries(columns.map((column) => [column, cells[column].text])), pins);
    for (const problem of found) report(id, problem);
  }
  for (const id of CASES) if (!seen.has(id)) report(id, "missing");
  return problems;
}

function nameProblems(calls) {
  const names = calls.map((call) => call.name?.toLowerCase());
  const unreadable = calls.filter((call) => call.name === null).map((call) => `failure table "${call.source}": the call name needs plain text`);
  const unnamed = names.includes("") ? ["Failure tables: a ### heading names no call"] : [];
  const repeated = new Set(names.filter((name, i) => name && names.indexOf(name) !== i));
  return [...unreadable, ...unnamed, ...[...repeated].map((name) => `failure table "${name}": the call has more than one ### heading`)];
}

function declaredPins(tokens) {
  const declarations = sectionsNamed(tokens, "pins")
    .flatMap((section) => declarationsIn(section, DECLARES_PIN_RE))
    .filter((line) => WHOLE_PIN_ID_RE.test(line));
  return new Set(pinLines(["## Pins", ...declarations.map((line) => `- ${line}`)].join("\n")).map((pin) => pin.id));
}

/**
 * What the failure tables of a plan that moves money or ownership lack. Empty for a plan whose Stakes answer "no" or say
 * nothing about it.
 * @param {string} planText
 * @returns {string[]}
 */
export function failureTableProblems(planText) {
  const { tokens, lines } = parsePlan(planText);
  const answer = moneyAnswerOf(tokens);
  if (answer === null || answer === "no") return [];
  const problems = answer === "yes" ? [] : [answer];
  const sections = sectionsNamed(tokens, "failure tables");
  if (!sections.length) return [...problems, "no ## Failure tables section"];
  if (sections.length > 1) problems.push("more than one ## Failure tables section");
  const { calls, noneLines, looseTables } = readTables(sections.flat(), lines);
  if (looseTables) problems.push("Failure tables: a table has no ### call heading above it");
  if (noneLines.includes(null)) problems.push('Failure tables: the "None:" line needs plain text');
  if (calls.length && noneLines.length) problems.push('Failure tables: a "None:" line stands beside calls');
  if (!calls.length && !noneLines.some((line) => line && hasReason(line.replace(NONE_LINE_RE, "")))) {
    problems.push('Failure tables: no table and no "None: <reason>" line');
  }
  const pins = declaredPins(tokens);
  return [...problems, ...nameProblems(calls), ...calls.flatMap((call) => callProblems(call, pins))];
}
