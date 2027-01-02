import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { TLA2TOOLS_VERSION, fileSha256, readPinnedJarSha } from "./conformance/traces.mjs";

const CHECK_LIMIT_MS = 300_000;
const MIN_JAVA = 11;
const MAX_TLC_INT = 2 ** 31 - 1;
const OWN_PREFIX = "GR_";
const TRACE_MODULE = `${OWN_PREFIX}Trace`;

const WORD = /\w*[A-Za-z]\w*/g;
const NAME = /(?<![\\\w]|(?<!\.)\.)\w*[A-Za-z]\w*/g;
const HEAD = /(?<!\w)(\w*[A-Za-z]\w*)\s*(?:\(([^()]*(?:\([^()]*\)[^()]*)*)\)|\[[^[\]]*(?:\[[^[\]]*\][^[\]]*)*\])?\s*$/;
const BEFORE_HEAD = /(?:^|-{4}|[\w)\]}"']|>>)\s*$/;
const OPERATOR_WORD = /\\[a-z]+\s*$/;
const MODULE_START = /-{4,}[ \t]*MODULE\s+(\w+)\s*-{4,}/;
const MODULE_END = /^[ \t]*={4,}/m;
const STATEMENT = "\\b(?:EXTENDS|CONSTANTS?|VARIABLES?|ASSUME|ASSUMPTION|AXIOM|THEOREM|LEMMA|PROPOSITION|COROLLARY|INSTANCE|RECURSIVE)\\b|-{4,}";
const STRUCTURE = new RegExp(`^LOCAL\\s+(?:${STATEMENT})|${STATEMENT}|\\bLET\\b|\\bIN\\b|(?<!=)==(?!=)`, "gm");
const VARIABLE_LIST = /\bVARIABLES?\s+(\w+(?:\s*,\s*\w+)*)/g;
const CONSTANT_LIST = /\bCONSTANTS?\s+(\w+(?:\([\s_,]*\))?(?:\s*,\s*\w+(?:\([\s_,]*\))?)*)/g;

export const TOKEN = /"[^"\n]*"|\\\\|<=>|-\+->|::=|<<|>>|=>|~>|::|:=|:>|<:|\/\\|\\\/|\\[A-Za-z]+|\w+|\S/g;
const CLOSED_BY = new Map([["(", ")"], ["[", "]"], ["{", "}"], ["<<", ">>"]]);
const CLOSERS = new Set(CLOSED_BY.values());
const JUNCTIONS = new Map([["\\/", "or"], ["\\lor", "or"], ["/\\", "and"], ["\\land", "and"]]);
const BULLETS = new Set(["\\/", "/\\"]);
const LOOSER_THAN_JUNCTIONS = new Set(["=>", "<=>", "\\equiv", "~>", "-+->"]);
const OPEN_ENDED = new Set(["\\E", "\\A", "\\EE", "\\AA", "IF", "CASE", "LET", "CHOOSE", "LAMBDA", "::"]);
const OPERAND_END = /^(?!(?:SUBSET|UNION|DOMAIN|ENABLED|UNCHANGED)$)(?:\w+|".*"|[)\]}']|>>)$/;

const CONFIG_KEYWORDS = new Set([
  "SPECIFICATION", "INIT", "NEXT", "INVARIANT", "INVARIANTS", "PROPERTY", "PROPERTIES", "CONSTANT", "CONSTANTS", "CONSTRAINT", "CONSTRAINTS",
  "ACTION_CONSTRAINT", "ACTION_CONSTRAINTS", "SYMMETRY", "VIEW", "TYPE", "TYPE_CONSTRAINT", "ALIAS", "POSTCONDITION", "CHECK_DEADLOCK",
]);
const CONFIG_KEYWORD = new RegExp(String.raw`(?<!\w)(${[...CONFIG_KEYWORDS].join("|")})(?!\w)`);
const CONFIG_REPLACEMENT = /<-\s*(?:\[\s*\w+\s*\]\s*)?(\w+)/g;
const CONFIG_GAP = /[ \t\n]*/y;
const CONFIG_NAME = String.raw`(?![WS]F_)[A-Za-z_]\w*`;
const CONFIG_STRING = String.raw`"[^"\\{}\n\uFFFD]*"`;
const CONFIG_SCALAR = String.raw`(?:${CONFIG_STRING}|-?[0-9]+|${CONFIG_NAME})`;
const CONFIG_SET = String.raw`\{[ \t]*(?:${CONFIG_SCALAR}[ \t]*(?:,[ \t]*${CONFIG_SCALAR}[ \t]*)*)?\}`;
const CONFIG_WORD = new RegExp(String.raw`${CONFIG_NAME}(?=[ \t\n]|$)`, "y");
const CONFIG_SWITCH = /(?:TRUE|FALSE)(?=[ \t\n]|$)/y;
const CONFIG_BINDING = new RegExp(String.raw`(${CONFIG_NAME})[ \t]*=[ \t]*(${CONFIG_STRING}|${CONFIG_SET}|-?[0-9]+|${CONFIG_NAME})(?=[ \t\n]|$)`, "y");

const LINE_KEYS = new Set(["run", "action", "inputs", "state", "refused"]);
const STATES_LEFT = /^[\d,]+ states generated, [\d,]+ distinct states found, ([\d,]+) states left on queue\.$/gm;

/** What the model prints comes in quotes, on one line; it is not a report of the checker. */
const PRINTED_STRING = /"(?:\\.|[^"\\\n])*"/g;
const TOOL_FAILURE = new RegExp([
  String.raw`(?<!\bproduced the following )\bError:`,
  String.raw`\w\.[\w$]*(?:Exception|Error|Throwable)\b`,
  String.raw`\w(?:Exception|Error):`,
  String.raw`\bException in thread\b`,
  String.raw`^Caused by:`,
  String.raw`^at [\w.$/@]+\(`,
  String.raw`\bJava StackOverflowError\b`,
  String.raw`\bout of memory\b`,
  String.raw`\bA fatal error has been detected\b`,
  String.raw`\bCannot find source file\b`,
  String.raw`\bDisk I/O error\b`,
  String.raw`\bwhen (?:reading|writing) the disk\b`,
  String.raw`\bTLC bug\b`,
  String.raw`\bTLC encountered the following error\b`,
  String.raw`\bTLC could not make a directory\b`,
  String.raw`\bTLC writes its files to a directory\b`,
  String.raw`\bTLC could not read in the trace\b`,
  String.raw`\bTLC failed in checking traces\b`,
  String.raw`\bWrong invocation of TLC error printer\b`,
  String.raw`\berror while (?:parsing|formating)\b`,
  String.raw`\bAssertion error in\b`,
  String.raw`\bRegistry initialization error\b`,
  String.raw`\bFound a Java class for module .* but unable to read\b`,
  String.raw`\bFailed to recover the (?:initial|next) state from its fingerprint\b`,
  String.raw`\bThe fingerprint is not in set\b`,
  String.raw`\bis already on disk\b`,
  String.raw`\bFailed to construct a path\b`,
  String.raw`\ban obsolete disk file\b`,
  String.raw`\bUnable not rename file\b`,
  String.raw`^(?:\w+: )?Unable to open `,
  String.raw`\bThe provided input stream was null\b`,
  String.raw`\bFile must be not null\b`,
  String.raw`\bIndex error\.`,
  String.raw`\bProgress report thread died\b`,
  String.raw`\bThread has been interrupted\b`,
].join("|"), "i");

const wordsOf = (code) => new Set(code.match(WORD) ?? []);
/** The names in the `code` of a definition, without the words after a backslash and the fields that are read from a record. */
export const namesOf = (code) => new Set(code.match(NAME) ?? []);

/**
 * The source in two versions with every character in its old column: `text` without comments, `code` also without what is
 * inside strings. Block comments nest, and a carriage return ends a line, as in TLC. `closed` is false when a block comment
 * has no end.
 */
function withoutComments(source) {
  const input = source.replace(/\r\n?/g, "\n");
  let text = "";
  let code = "";
  let depth = 0;
  let i = 0;
  const blank = (count) => {
    const gap = input.slice(i, i + count).replace(/[^\n\t]/g, " ");
    text += gap;
    code += gap;
    i += count;
  };
  while (i < input.length) {
    const two = input.slice(i, i + 2);
    if (two === "(*") {
      depth += 1;
      blank(2);
    } else if (depth > 0) {
      if (two === "*)") depth -= 1;
      blank(two === "*)" ? 2 : 1);
    } else if (two === "\\*") {
      const end = input.indexOf("\n", i);
      blank((end < 0 ? input.length : end) - i);
    } else if (input[i] === '"') {
      const literal = /^"(?:\\.|[^"\\\n])*"?/.exec(input.slice(i))[0];
      const inside = literal.length > 1 && literal.endsWith('"') ? literal.length - 2 : literal.length - 1;
      text += literal;
      code += `"${" ".repeat(inside)}${literal.slice(1 + inside)}`;
      i += literal.length;
    } else {
      text += input[i];
      code += input[i];
      i += 1;
    }
  }
  return { text, code, closed: depth === 0 };
}

const paramsOf = (list) => (list ?? "").replace(/\([^()]*\)/g, "").split(",").map((p) => p.trim()).filter(Boolean);
const lineOf = (code, index) => code.slice(0, index).split("\n").length;

function readModule(file, source) {
  const input = source.replace(/\r\n?/g, "\n");
  const start = MODULE_START.exec(input);
  if (!start) return { problems: [`${file} has no module`], top: [], inner: [], parts: [], constants: [], variables: [], words: new Set() };
  const startsAt = start.index + start[0].length;
  const whole = withoutComments(input.slice(startsAt));
  const end = MODULE_END.exec(whole.code)?.index ?? whole.code.length;
  const code = whole.code.slice(0, end);
  const text = whole.text.slice(0, end);
  const firstLine = lineOf(input, startsAt);

  const problems = [];
  for (const [word] of code.matchAll(/\b(?:INSTANCE|LOCAL)\b/g)) problems.push(`${file} uses ${word}`);
  if (MODULE_START.test(code)) problems.push(`${file} has a module inside its module`);

  const heads = [];
  const cuts = [code.length];
  const partStarts = [{ name: null, from: 0 }];
  let letDepth = 0;
  let after = 0;
  for (const token of code.matchAll(STRUCTURE)) {
    if (token[0] === "LET") letDepth += 1;
    else if (token[0] === "IN") letDepth = Math.max(0, letDepth - 1);
    else if (token[0] !== "==") {
      if (letDepth > 0) continue;
      partStarts.push({ name: null, from: token.index });
      if (token.index === 0 || code[token.index - 1] === "\n") cuts.push(token.index);
    } else {
      const before = code.slice(after, token.index);
      const head = HEAD.exec(before);
      const lead = head ? before.slice(0, head.index) : "";
      after = token.index + 2;
      if (!head || !BEFORE_HEAD.test(lead) || OPERATOR_WORD.test(lead)) {
        problems.push(`${file}:${firstLine + lineOf(code, token.index) - 1} has a definition whose head cannot be read`);
        continue;
      }
      const nameAt = token.index - before.length + head.index;
      const lineStart = code.lastIndexOf("\n", nameAt - 1) + 1;
      const top = letDepth === 0 && /^(?:LOCAL\s+)?$/.test(code.slice(lineStart, nameAt));
      if (top) cuts.push(lineStart);
      if (letDepth === 0) partStarts.push({ name: head[1], from: nameAt });
      heads.push({ name: head[1], params: paramsOf(head[2]), plain: head[0].trim() === head[1], top, from: top ? lineStart : nameAt, body: after });
    }
  }
  cuts.sort((a, b) => a - b);
  const definitions = heads.map(({ name, params, plain, top, from, body }) => {
    const to = cuts.find((cut) => cut > from);
    return { name, params, plain, top, code: code.slice(from, to), text: text.slice(from, to), bodyAt: body - from };
  });
  const parts = partStarts.map(({ name, from }, n) => {
    const at = startsAt + from;
    const end = partStarts[n + 1]?.from;
    return { name, file, line: lineOf(input, at), column: at - input.lastIndexOf("\n", at - 1), code: code.slice(from, end), text: text.slice(from, end) };
  });
  return {
    problems,
    top: definitions.filter((d) => d.top),
    inner: definitions.filter((d) => !d.top),
    parts,
    constants: [...code.matchAll(CONSTANT_LIST)].flatMap((m) => paramsOf(m[1])),
    variables: [...code.matchAll(VARIABLE_LIST)].flatMap((m) => m[1].split(",").map((v) => v.trim())),
    words: new Set([start[1], ...wordsOf(code)]),
  };
}

/**
 * Reads the `.tla` files of a model folder. `defs` holds the definitions that start a line, `inner` those inside or indented
 * under another one (a list per name), and `problems` what this reader cannot follow. `parts` is every module cut at each
 * definition and statement that is not inside a LET, wherever on its line it starts: the `name` it defines, null for a
 * statement, its `code`, its `text` (the same stretch with strings kept), and the `file`, `line` and `column` where it starts, both counted from 1.
 */
export function readModel(dir) {
  const model = { defs: new Map(), inner: new Map(), parts: [], constants: [], variables: [], words: new Set(), problems: [] };
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".tla")).sort()) {
    const module = readModule(file, fs.readFileSync(path.join(dir, file), "utf8"));
    model.problems.push(...module.problems);
    model.parts.push(...module.parts);
    model.constants.push(...module.constants);
    model.variables.push(...module.variables);
    for (const word of module.words) model.words.add(word);
    for (const def of module.top) {
      if (model.defs.has(def.name)) model.problems.push(`${def.name} is defined twice`);
      model.defs.set(def.name, def);
    }
    for (const def of module.inner) model.inner.set(def.name, [...(model.inner.get(def.name) ?? []), def]);
  }
  for (const word of model.words) if (word.startsWith(OWN_PREFIX)) model.problems.push(`${word} starts with ${OWN_PREFIX}, which the trace check uses`);
  return model;
}

const definitionsOf = (model, name) => [model.defs.get(name), ...(model.inner.get(name) ?? [])].filter(Boolean);

function reachedFrom(model, name) {
  const seen = new Set();
  const todo = [name];
  while (todo.length) {
    const next = todo.pop();
    if (seen.has(next)) continue;
    seen.add(next);
    for (const def of definitionsOf(model, next)) todo.push(...wordsOf(def.code));
  }
  return seen;
}

const isPrimed = (model, name) => definitionsOf(model, name).some((def) => def.code.includes("'"));
const saysUnchanged = (model, name) => definitionsOf(model, name).some((def) => /\bUNCHANGED\b/.test(def.code));

class UnreadableConfig extends Error {}

/**
 * Reads the whole configuration: TLC gets one written by this script, so what is wrong in this one is found here or never.
 * It is stricter than TLC. `operands` holds the names per directive, `bindings` the constants that get a value,
 * `constants` the text that gives them, and `modelValues` the plain names in it, which TLC holds equal to nothing else.
 */
function readConfig(cfg) {
  const { text, closed } = withoutComments(cfg);
  const config = { problems: [], operands: { SPECIFICATION: [], INIT: [], NEXT: [], INVARIANT: [] }, bindings: [], modelValues: [], constants: [] };
  const seen = new Set();
  let at = 0;
  const peek = (pattern) => {
    pattern.lastIndex = at;
    return pattern.exec(text);
  };
  const take = (pattern) => {
    const match = peek(pattern);
    if (match) at += match[0].length;
    return match;
  };
  const refuse = (what) => { throw new UnreadableConfig(`${what}: ${text.slice(at).split("\n", 1)[0].trim() || "nothing"}`); };
  const listEnds = () => {
    take(CONFIG_GAP);
    return at === text.length || CONFIG_KEYWORDS.has(peek(CONFIG_WORD)?.[0]);
  };
  const readName = (keyword) => {
    if (listEnds()) refuse(`${keyword} has no name before`);
    const name = peek(CONFIG_WORD)?.[0];
    if (!name) refuse(`${keyword} is followed by something that is not a name`);
    if (config.operands[keyword].includes(name)) refuse(`${keyword} names ${name} twice`);
    config.operands[keyword].push(name);
    take(CONFIG_WORD);
  };
  const readBinding = () => {
    const [, name, value] = peek(CONFIG_BINDING) ?? refuse("a constant is not one plain Name = value");
    if (config.bindings.includes(name)) refuse(`${name} gets a value twice`);
    if (CONFIG_KEYWORDS.has(value)) refuse(`${name} gets a keyword as its value`);
    config.bindings.push(name);
    const names = value.replace(/"[^"]*"/g, "").match(WORD) ?? [];
    config.modelValues.push(...names.filter((word) => word !== "TRUE" && word !== "FALSE"));
    take(CONFIG_BINDING);
  };
  const readers = {
    SPECIFICATION: () => readName("SPECIFICATION"),
    INIT: () => readName("INIT"),
    NEXT: () => readName("NEXT"),
    INVARIANT: () => {
      do readName("INVARIANT"); while (!listEnds());
    },
    CONSTANT: () => {
      const from = at;
      while (!listEnds()) readBinding();
      config.constants.push(text.slice(from, at));
    },
    CHECK_DEADLOCK: () => {
      take(CONFIG_GAP);
      if (!take(CONFIG_SWITCH)) refuse("CHECK_DEADLOCK is neither TRUE nor FALSE");
    },
  };
  try {
    if (!closed) throw new UnreadableConfig("a comment has no end");
    for (take(CONFIG_GAP); at < text.length; take(CONFIG_GAP)) {
      const keyword = peek(CONFIG_WORD)?.[0].replace(/^(INVARIANT|CONSTANT)S$/, "$1");
      if (!Object.hasOwn(readers, keyword ?? "")) refuse("this is no directive that a trace check knows");
      if (seen.has(keyword) && !["INVARIANT", "CONSTANT"].includes(keyword)) refuse(`${keyword} stands twice`);
      seen.add(keyword);
      take(CONFIG_WORD);
      readers[keyword]();
    }
  } catch (err) {
    if (!(err instanceof UnreadableConfig)) throw err;
    config.problems.push(`the configuration cannot be read: ${err.message}`);
  }
  return config;
}

/**
 * The names whose definitions a configuration makes the checker read: those that a directive lists and those that replace a
 * constant (`Name <- Definition`). A value that a constant gets is none, also when it is a model value with such a name.
 */
export function namesReadByConfig(cfg) {
  const [, ...sections] = withoutComments(cfg).code.split(CONFIG_KEYWORD);
  return sections.flatMap((text, n) => {
    if (n % 2 === 0) return [];
    return /^CONSTANTS?$/.test(sections[n - 1]) ? [...text.matchAll(CONFIG_REPLACEMENT)].map(([, name]) => name) : text.match(WORD) ?? [];
  });
}

function initAndNext(model, config) {
  const { SPECIFICATION: specs, INIT: inits, NEXT: nexts } = config.operands;
  if (specs.length === 0 && inits.length === 1 && nexts.length === 1) return { init: inits[0], next: nexts[0] };
  if (specs.length !== 1 || inits.length || nexts.length) return { problem: "the configuration names neither one SPECIFICATION nor one INIT and one NEXT" };
  const def = model.defs.get(specs[0]);
  const form = /^\s*(?:\/\\\s*)?(\w+)\s*\/\\\s*\[\]\s*\[\s*(\w+)\s*\]_(?:\w+|<<[^<>]*>>)\s*$/.exec(def?.code.slice(def.bodyAt) ?? "");
  return form ? { init: form[1], next: form[2] } : { problem: `${specs[0]} is not Init /\\ [][Next]_vars` };
}

/**
 * The names of the initial predicate and the next-state relation, the actions that `Next` names, and the definitions named
 * there that change nothing (`idle`). `modelValues` are the names a log cannot hold, and `problems` says why a trace check
 * cannot be made from this model.
 */
export function modelShape(model, cfg) {
  const config = readConfig(cfg);
  const shape = { init: null, next: null, actions: [], idle: [], modelValues: config.modelValues, problems: [...config.problems] };
  if (config.problems.length) return shape;
  for (const name of config.bindings) if (!model.constants.includes(name)) shape.problems.push(`the configuration sets ${name}, which is not a constant of the model`);
  const { init, next, problem } = initAndNext(model, config);
  if (problem) return { ...shape, problems: [...shape.problems, problem] };
  Object.assign(shape, { init, next });
  for (const name of new Set([...config.operands.SPECIFICATION, init, next, ...config.operands.INVARIANT])) {
    if (!model.defs.has(name)) shape.problems.push(`${name} is not a definition this reader found`);
    else if (!model.defs.get(name).plain) shape.problems.push(`the configuration names ${name}, a definition with parameters`);
  }
  if (!model.defs.has(next)) return shape;

  const def = model.defs.get(next);
  const body = def.code.slice(def.bodyAt);
  for (const [, name] of body.matchAll(/([^\s']*)\s*'/g)) shape.problems.push(`${next} itself changes ${name}, in a step with no name`);
  if (/\bUNCHANGED\b/.test(body)) shape.problems.push(`${next} itself says UNCHANGED, in a step with no name`);
  if (/\bENABLED\b/.test(body)) shape.problems.push(`${next} itself uses ENABLED`);
  const bound = boundNames(body);
  for (const name of namesOf(body)) {
    if (bound.has(name) && !model.defs.has(name)) continue;
    const reached = [...reachedFrom(model, name)];
    const action = reached.find((other) => isPrimed(model, other));
    if (!action && !reached.some((other) => saysUnchanged(model, other))) continue;
    if (!model.defs.has(name)) shape.problems.push(`${next} names ${name}, whose definition does not start a line`);
    else if (!action) shape.idle.push(name);
    else if (isPrimed(model, name)) shape.actions.push(name);
    else shape.problems.push(`${next} reaches ${action} only through ${name}`);
  }
  shape.problems.push(...misplacedSteps(shape, def));
  return shape;
}

function boundNames(body) {
  const binders = [...body.matchAll(/\\[EA]\b([^:]*):/g)].map((m) => m[1]);
  return new Set(binders.flatMap((binder) => [...binder.matchAll(/((?:\w+\s*,\s*)*\w+)\s*\\in\b/g)].flatMap((m) => m[1].split(",").map((name) => name.trim()))));
}

class UnclearNext extends Error {}

function tokensOf({ code, text, bodyAt }) {
  if (/[^ -~\n]/.test(text.slice(bodyAt))) throw new UnclearNext("it has a tab or a character outside ASCII, so its columns are not certain");
  const open = [];
  const tokens = [...code.matchAll(TOKEN)].filter(({ index }) => index >= bodyAt).map(({ 0: text, index }) => {
    if (text === open.at(-1)) open.pop();
    else if (CLOSERS.has(text)) throw new UnclearNext(`${text} closes nothing`);
    const token = { text, at: index, column: index - code.lastIndexOf("\n", index), depth: open.length };
    if (CLOSED_BY.has(text)) open.push(CLOSED_BY.get(text));
    return token;
  });
  if (open.length) throw new UnclearNext(`${open.at(-1)} is missing`);
  return tokens;
}

/** The items of a bulleted list. TLA+ ends such a list at the first token that is not to the right of its bullets. */
function listItems(span) {
  const [bullet] = span;
  if (!BULLETS.has(bullet.text)) throw new UnclearNext(`${bullet.text} has nothing on its left`);
  const items = [];
  for (const token of span) {
    if (token.column > bullet.column) items.at(-1).push(token);
    else if (token.column === bullet.column && token.text === bullet.text && token.depth === bullet.depth) items.push([]);
    else throw new UnclearNext(`${token.text} is not to the right of the ${bullet.text} list it follows`);
  }
  return items;
}

/** The operands of the loosest `and` or `or` of an expression; without a `kind`, something else is the loosest. */
function junctionOf(span) {
  const [first] = span;
  if (JUNCTIONS.has(first.text)) return { kind: JUNCTIONS.get(first.text), parts: listItems(span) };
  const parts = [[]];
  let kind;
  for (const [n, token] of span.entries()) {
    const outer = token.depth === first.depth;
    if (outer && LOOSER_THAN_JUNCTIONS.has(token.text)) return { parts: [span] };
    const startsList = outer && JUNCTIONS.has(token.text) && !OPERAND_END.test(span[n - 1].text);
    if (startsList) listItems(span.slice(n));
    if (startsList || (outer && OPEN_ENDED.has(token.text))) {
      parts.at(-1).push(...span.slice(n));
      break;
    }
    if (outer && JUNCTIONS.has(token.text)) {
      if (kind && kind !== JUNCTIONS.get(token.text)) throw new UnclearNext("it mixes /\\ and \\/ without parentheses");
      kind = JUNCTIONS.get(token.text);
      parts.push([]);
    } else parts.at(-1).push(token);
  }
  return { kind, parts };
}

const inParentheses = (span) => span.length > 2 && span[0].text === "(" && span.at(-1).text === ")"
  && span.slice(1, -1).every((token) => token.depth > span[0].depth);

function alternativesOf(span) {
  if (span.length === 0) throw new UnclearNext("an operand is missing");
  const [first] = span;
  if (first.text === "\\E") {
    const colon = span.findIndex((token) => token.depth === first.depth && token.text === ":");
    const nested = span.slice(1, Math.max(colon, 1)).some((token) => token.depth === first.depth && OPEN_ENDED.has(token.text));
    if (colon < 0 || nested) throw new UnclearNext("the end of what a \\E binds is not certain");
    return alternativesOf(span.slice(colon + 1));
  }
  const { kind, parts } = junctionOf(span);
  if (kind === "or") return parts.flatMap(alternativesOf);
  return inParentheses(span) ? alternativesOf(span.slice(1, -1)) : [span];
}

function conjunctsOf(span) {
  if (span.length === 0) throw new UnclearNext("an operand is missing");
  const { kind, parts } = junctionOf(span);
  return kind === "and" ? parts.flatMap(conjunctsOf) : [span];
}

/**
 * The step names of `Next` that do not stand for the one whole step of an alternative. The trace check adds "and the log
 * names this action" to each name, which keeps the meaning of `Next` only in that place.
 */
function misplacedSteps({ next, actions, idle }, def) {
  const steps = new Set([...actions, ...idle]);
  const isCall = (span) => steps.has(span[0].text) && (span.length === 1 || inParentheses(span.slice(1)));
  const problems = [];
  const whole = new Set();
  try {
    for (const alternative of alternativesOf(tokensOf(def))) {
      const calls = conjunctsOf(alternative).filter(isCall).map(([name]) => name);
      for (const { at } of calls) whole.add(at);
      if (calls.length > 1) problems.push(`${next} joins ${calls.map(({ text }) => text).join(" and ")} in one step`);
      if (calls.length === 0) problems.push(`${next} has an alternative that is no step: ${alternative.map(({ text }) => text).join(" ")}`);
    }
  } catch (err) {
    if (!(err instanceof UnclearNext)) throw err;
    return [`${next} cannot be read as a choice of steps: ${err.message}`];
  }
  for (const { 0: name, index } of def.code.matchAll(NAME)) {
    if (index >= def.bodyAt && steps.has(name) && !whole.has(index)) problems.push(`${next} uses ${name} inside another expression, not as a whole step`);
  }
  return problems;
}

/** The variables that the invariants of the configuration read, directly or through any definition. */
export function ruleVariables(model, cfg) {
  const { problems, operands: { INVARIANT: rules } } = readConfig(cfg);
  if (problems.length || rules.some((rule) => definitionsOf(model, rule).length === 0)) return [...model.variables];
  const read = new Set(rules.flatMap((rule) => [...reachedFrom(model, rule)]));
  return model.variables.filter((variable) => read.has(variable));
}

function viewProblems(model, view) {
  if (!Array.isArray(view) || view.length === 0) return ["the view names nothing"];
  return view.flatMap((name, n) => {
    if (view.indexOf(name) !== n) return [`the view names ${name} twice`];
    if (model.variables.includes(name)) return [];
    const def = model.defs.get(name);
    if (!def) return [`the view names ${name}, which is neither a variable nor a definition of the model`];
    if (def.params.length) return [`the view names ${name}, a definition with parameters`];
    const primed = [...reachedFrom(model, name)].some((other) => isPrimed(model, other) || saysUnchanged(model, other));
    return primed ? [`the view names ${name}, a definition that reads the next state`] : [];
  });
}

class UnreadableLine extends Error {}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function toTla(value) {
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (Number.isInteger(value) && Math.abs(value) <= MAX_TLC_INT) return value < 0 ? `(${value})` : String(value);
  if (typeof value === "string" && /^[ -~]*$/.test(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `<<${value.map(toTla).join(", ")}>>`;
  if (isObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === "$set" && Array.isArray(value.$set)) return `{${value.$set.map(toTla).join(", ")}}`;
    if (keys.length && keys.every((key) => /^[A-Za-z]\w*$/.test(key))) return `[${keys.map((key) => `${key} |-> ${toTla(value[key])}`).join(", ")}]`;
  }
  throw new UnreadableLine(`${JSON.stringify(value) ?? String(value)} is not a value the model can have`);
}

function lineToTla(line, first, model, shape, view) {
  if (!isObject(line) || !isObject(line.state)) throw new UnreadableLine("it has no state");
  const unknownKey = Object.keys(line).find((key) => !LINE_KEYS.has(key));
  if (unknownKey !== undefined) throw new UnreadableLine(`${JSON.stringify(unknownKey)} is not something a line can have`);
  const { action, inputs = {}, state, refused = false } = line;
  if (first !== (action === "Init")) throw new UnreadableLine(first ? "the first line of a run is not Init" : "Init comes after the first line");
  if (!first && !shape.actions.includes(action) && !shape.idle.includes(action)) throw new UnreadableLine(`${JSON.stringify(action)} is not an action of the model`);
  if (typeof refused !== "boolean" || (first && refused)) throw new UnreadableLine("its refused is not one a line can have");
  if (!isObject(inputs)) throw new UnreadableLine("its inputs are not an object");
  const params = first ? [] : model.defs.get(action).params;
  const unknown = Object.keys(inputs).find((name) => !params.includes(name));
  if (unknown !== undefined) throw new UnreadableLine(`${unknown} is not a parameter of ${action}`);
  const valueOf = (from, name, what) => {
    if (!Object.hasOwn(from, name)) throw new UnreadableLine(`it has no value for the ${what} ${name}`);
    const value = toTla(from[name]);
    const modelValue = shape.modelValues.find((word) => value.includes(`"${word}"`));
    if (modelValue !== undefined) throw new UnreadableLine(`${modelValue} is a model value of the configuration, which no logged string is equal to`);
    return value;
  };
  const values = view.map((name) => `${name} |-> ${valueOf(state, name, "observed")}`);
  return `[a |-> "${action}", in |-> <<${params.map((name) => valueOf(inputs, name, "input")).join(", ")}>>, `
    + `no |-> ${refused ? "TRUE" : "FALSE"}, s |-> [${values.join(", ")}]]`;
}

function runsToTla(runs, model, shape, view) {
  return runs.map((run, r) => {
    if (!Array.isArray(run) || run.length === 0) throw new UnreadableLine(`run ${r + 1} has no lines`);
    return run.map((line, l) => {
      try {
        return lineToTla(line, l === 0, model, shape, view);
      } catch (err) {
        if (err instanceof UnreadableLine) throw new UnreadableLine(`run ${r + 1}, line ${l + 1}: ${err.message}`);
        throw err;
      }
    });
  });
}

function* namesOfLength(length) {
  const letters = "ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrqponmlkjihgfedcba";
  for (const letter of letters) {
    if (length === 1) yield letter;
    else for (let n = 0; n < Math.min(36 ** (length - 1), 1000); n++) yield letter + n.toString(36).padStart(length - 1, "0");
  }
}

/** Names as long as the ones they stand for: TLA+ reads the lists in a copied `Next` by column. */
function twinNames(model, names) {
  const taken = new Set(model.words);
  const twins = new Map();
  for (const name of names) {
    const twin = namesOfLength(name.length).find((candidate) => !taken.has(candidate));
    if (!twin) return { problem: `there is no free name as long as ${name}` };
    taken.add(twin);
    twins.set(name, twin);
  }
  return { twins };
}

/**
 * Only a copied action moves `GR_i`, so a step that `Next` takes without one leaves `GR_i` unset, which TLC reports as an
 * error. A step must also be one of the model's own `Next`. TLC evaluates an invariant once per distinct state, so `GR_Seen`
 * prints one line for each state that fits the log. The `GR_N` definitions make TLC look up the names that only the guard's
 * own configuration uses; it allows a prime on nothing but a state predicate. With `leftOut`, a list of names per run, the
 * last line of a run is compared without them.
 */
function traceModule({ model, shape, names, view, logs, twins, marker, leftOut }) {
  const variables = `<<${model.variables.join(", ")}>>`;
  const next = model.defs.get(shape.next);
  const twinNext = twins.get(shape.next);
  const copyOfNext = next.text.slice(0, next.bodyAt).replace(shape.next, twinNext)
    + spliceNames(next.code.slice(next.bodyAt), next.text.slice(next.bodyAt), twins);
  const lookUps = [...names.specs, ...[shape.init, ...names.rules].map((name) => `${name}'`)];
  const copyOfAction = (name) => {
    const params = model.defs.get(name).params.map((param) => OWN_PREFIX + param);
    const call = params.length ? `(${params.join(", ")})` : "";
    return `${twins.get(name)}${call} == GR_e.a = "${name}" /\\ GR_e.in = <<${params.join(", ")}>> /\\ GR_i' = GR_i + 1 /\\ ${name}${call}`;
  };
  const setOf = (left) => `{${left.map((name) => `"${name}"`).join(", ")}}`;
  const compares = leftOut ? `GR_Out == <<${leftOut.map(setOf).join(", ")}>>
GR_Compares(GR_n) == GR_i + 2 \\in DOMAIN GR_Log \\/ GR_n \\notin GR_Out[GR_tr]
` : "";
  const fits = (prime) => (leftOut
    ? view.map((name) => `(GR_Compares("${name}") => ${name}${prime} = GR_e.s.${name})`).join(" /\\ ")
    : `GR_View${prime} = GR_e.s`);
  return `---- MODULE ${TRACE_MODULE} ----
EXTENDS Rules, Integers, TLC
VARIABLES GR_tr, GR_i
${logs.map((lines, n) => `GR_L${n + 1} == <<${lines.join(",\n  ")}>>`).join("\n")}
GR_Logs == <<${logs.map((_, n) => `GR_L${n + 1}`).join(", ")}>>
GR_Log == GR_Logs[GR_tr]
GR_e == GR_Log[GR_i + 1]
GR_View == [${view.map((name) => `${name} |-> ${name}`).join(", ")}]
${compares}${[...shape.actions, ...shape.idle].map(copyOfAction).join("\n")}
${copyOfNext}

${lookUps.map((read, n) => `GR_N${n + 1} == ${read}`).join("\n")}

GR_Init == GR_tr \\in DOMAIN GR_Logs /\\ GR_i = 0 /\\ ${shape.init}
GR_Stay == ${fits("")} /\\ GR_i' = GR_i + 1 /\\ UNCHANGED ${variables}
GR_Next == /\\ GR_i + 1 \\in DOMAIN GR_Log
           /\\ GR_tr' = GR_tr
           /\\ IF GR_i = 0 THEN GR_Stay
              ELSE IF GR_e.no THEN ~ENABLED ${twinNext} /\\ GR_Stay
              ELSE ${twinNext} /\\ ${fits("'")} /\\ ${shape.next}
GR_Spec == GR_Init /\\ [][GR_Next]_<<GR_tr, GR_i, ${model.variables.join(", ")}>>
GR_Seen == PrintT(<<"${marker}", GR_tr, GR_i>>)
====
`;
}

function spliceNames(code, text, twins) {
  let out = "";
  let at = 0;
  for (const { 0: name, index } of code.matchAll(NAME)) {
    if (!twins.has(name)) continue;
    out += text.slice(at, index) + twins.get(name);
    at = index + name.length;
  }
  return out + text.slice(at);
}

/** The pinned checker as `{jar, sha256, java}`, or `{reason}` when the jar is not the pinned one or there is no Java 11. */
export function pinnedChecker() {
  const cacheHome = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  const jar = path.resolve(process.env.TLA2TOOLS_JAR || path.join(cacheHome, "tlc", `tla2tools-${TLA2TOOLS_VERSION}.jar`));
  if (!fs.statSync(jar, { throwIfNoEntry: false })?.isFile()) return { reason: `no jar at ${jar}` };
  const pin = readPinnedJarSha();
  const sha256 = fileSha256(jar);
  if (sha256 !== pin) return { reason: `jar ${jar} has sha256 ${sha256}, not the tlc-check.sh pin ${pin}` };
  const run = spawnSync("java", ["-version"], { encoding: "utf8" });
  const version = /^.*version "(?:1\.)?(\d+).*$/m.exec(`${run.stdout ?? ""}${run.stderr ?? ""}`);
  if (run.status !== 0 || !version) return { reason: "no java that runs" };
  if (Number(version[1]) < MIN_JAVA) return { reason: `java is older than ${MIN_JAVA}: ${version[0].trim()}` };
  return { jar, sha256, java: version[0].trim() };
}

/**
 * The line of the checker's `output` that says that the checker failed or met an error, or undefined when none does. Of several
 * it is the first that starts with `Error:`, else the first.
 */
export function signOfFailure(output) {
  const signs = output.split("\n").map((line) => line.trim()).filter((line) => TOOL_FAILURE.test(line.replace(PRINTED_STRING, '""')));
  return signs.find((line) => line.startsWith("Error:")) ?? signs[0];
}

function runChecker({ checker, dir, module, config, limitMs }) {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-replay-")));
  try {
    for (const name of fs.readdirSync(dir).filter((file) => file.endsWith(".tla"))) fs.copyFileSync(path.join(dir, name), path.join(work, name));
    fs.writeFileSync(path.join(work, `${TRACE_MODULE}.tla`), module);
    fs.writeFileSync(path.join(work, `${TRACE_MODULE}.cfg`), config);
    const run = spawnSync("java", [`-Djava.io.tmpdir=${work}`, "-cp", checker.jar, "tlc2.TLC", "-metadir", path.join(work, "states"),
      "-workers", "1", "-deadlock", "-config", `${TRACE_MODULE}.cfg`, TRACE_MODULE],
    { cwd: work, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: limitMs, killSignal: "SIGKILL" });
    const log = `${run.stdout ?? ""}${run.stderr ?? ""}`;
    const sign = signOfFailure(`${run.stdout ?? ""}\n${run.stderr ?? ""}`);
    if (sign !== undefined) return { reason: sign };
    if (run.error?.code === "ETIMEDOUT") return { reason: `the checker did not end within ${limitMs / 1000} s` };
    if (run.error) return { reason: `the checker did not run: ${run.error.message}` };
    const complete = run.status === 0 && /No error has been found/.test(log) && [...log.matchAll(STATES_LEFT)].at(-1)?.[1] === "0";
    if (complete) return { log };
    return { reason: `the checker ended with exit ${run.status ?? run.signal} and no completed check` };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Per run the number of states of the model that fit it before its first line and after each of its lines. */
function countFitting(log, runs, marker) {
  const fitting = runs.map((run) => new Array(run.length + 1).fill(0));
  for (const [, run, line] of log.matchAll(new RegExp(`^<<"${marker}", (\\d+), (\\d+)>>$`, "gm"))) fitting[run - 1][line] += 1;
  const unstarted = fitting.findIndex((states) => states[0] === 0);
  if (unstarted >= 0) return { reason: `no verdict: run ${unstarted + 1} was not started by the checker` };
  return { fitting };
}

function verdicts(fitting) {
  for (const [r, states] of fitting.entries()) {
    const line = states.findIndex((count, l) => l > 0 && count > 1);
    if (line > 0) return { reason: `no verdict: run ${r + 1}, line ${line}: the model has ${states[line]} states that fit the log` };
  }
  return {
    runs: fitting.map((states) => {
      const refusedAt = states.indexOf(0);
      return refusedAt < 0 ? { accepted: true } : { accepted: false, line: refusedAt };
    }),
  };
}

function fitRuns({ dir, runs, view, leftOut, limitMs }) {
  const cfg = fs.readFileSync(path.join(dir, "Normal.cfg"), "utf8");
  const model = readModel(dir);
  const shape = modelShape(model, cfg);
  const problems = [...model.problems, ...shape.problems];
  if (problems.length) return { reason: `the model cannot be compared: ${problems.join("; ")}` };
  const wrongNames = viewProblems(model, view);
  if (wrongNames.length) return { reason: wrongNames.join("; ") };
  if (runs.length === 0) return { reason: "there are no runs to judge" };
  let logs;
  try {
    logs = runsToTla(runs, model, shape, view);
  } catch (err) {
    if (err instanceof UnreadableLine) return { reason: `a line cannot be read: ${err.message}` };
    throw err;
  }
  const { twins, problem } = twinNames(model, [shape.next, ...shape.actions, ...shape.idle]);
  if (problem) return { reason: `the model cannot be compared: ${problem}` };
  const checker = pinnedChecker();
  if (checker.reason) return { reason: `no pinned checker: ${checker.reason}` };
  const { operands, constants } = readConfig(cfg);
  const names = { specs: operands.SPECIFICATION, rules: operands.INVARIANT };
  const marker = crypto.randomBytes(16).toString("hex");
  const config = ["SPECIFICATION GR_Spec", "INVARIANT GR_Seen", ...constants.map((text) => `CONSTANTS${text}`)].join("\n");
  const module = traceModule({ model, shape, names, view, logs, twins, marker, leftOut });
  const check = runChecker({ checker, dir, module, config: `${config}\n`, limitMs });
  if (check.reason) return { reason: `no verdict: ${check.reason}`, checker };
  return { ...countFitting(check.log, runs, marker), checker };
}

/**
 * Asks the pinned TLC whether the model in `dir` can take every line of every run. A run is its list of lines
 * `{action, inputs, state, refused}`, the first one `Init`; `view` names the variables and definitions compared with `state`.
 * Returns `{runs, checker}` with `{accepted: true}` or `{accepted: false, line}` (counted from 1) per run, or `{reason}` when
 * nothing was decided.
 */
export function judge(dir, runs, view, { limitMs = CHECK_LIMIT_MS } = {}) {
  const { fitting, ...rest } = fitRuns({ dir, runs, view, limitMs });
  return fitting ? { ...verdicts(fitting), ...rest } : rest;
}

/**
 * Counts the states of the model in `dir` that fit each run, when its last line is compared without the names that `leftOut`
 * lists for that run; the lines before it are compared with the whole `view`. `runs` and `view` are those of `judge`. Returns
 * `{runs, checker}` with one number per line for every run, or `{reason}` when nothing was counted.
 */
export function countStates(dir, runs, view, leftOut, { limitMs = CHECK_LIMIT_MS } = {}) {
  if (leftOut.length !== runs.length) return { reason: "there is not one list of names to leave out for every run" };
  const unknown = leftOut.flat().find((name) => !view.includes(name));
  if (unknown !== undefined) return { reason: `${unknown} is left out and not in the view` };
  const { fitting, ...rest } = fitRuns({ dir, runs, view, leftOut, limitMs });
  return fitting ? { runs: fitting.map((states) => states.slice(1)), ...rest } : rest;
}
