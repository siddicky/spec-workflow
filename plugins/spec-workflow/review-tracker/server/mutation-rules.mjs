// Adapted from githubnext/pdd-kit at commit d7d96c71a59f440cf63ff276a5ba805a24cb89e9
// (packages/core/src/workflows/lib/mutants.ts and mask-rules.ts), MIT License, Copyright GitHub, Inc.
// The full licence text (LICENSE.md at that commit) is in mutation-rules.LICENSE beside this file.
import path from "node:path";

const LANGUAGES = {
  ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".jsx": "javascript",
  ".ts": "typescript", ".mts": "typescript", ".cts": "typescript", ".tsx": "typescript",
  ".php": "php", ".py": "python", ".tla": "tla",
};

/** The language whose rules fit the file at `file`, or null when there are none for it. */
export const languageOf = (file) => LANGUAGES[path.extname(file)] ?? null;

const COMMENT = 1;
const STRING = 2;

const SPACE = /\s/;
const LINE_BREAK = /[\n\r\u2028\u2029]/;
const WORD_UNIT = /[^\s!"#%&'()*+,\-./:;<=>?@[\\\]^`{|}~]/;
const isSpace = (char) => char !== undefined && SPACE.test(char);
const isWordUnit = (char) => char !== undefined && WORD_UNIT.test(char);
const isDigit = (char) => char >= "0" && char <= "9";

const indexOrEnd = (text, needle, from) => {
  const found = text.indexOf(needle, from);
  return found < 0 ? text.length : found;
};
const pastOrEnd = (text, needle, from) => Math.min(text.length, indexOrEnd(text, needle, from) + needle.length);
const pastEscape = (text, at) => at + (text.startsWith("\r\n", at + 1) ? 3 : 2);

function stringEnd(text, open, { overLines }) {
  let at = open + 1;
  while (at < text.length && text[at] !== text[open] && (overLines || text[at] !== "\n")) {
    at = text[at] === "\\" ? pastEscape(text, at) : at + 1;
  }
  return Math.min(at + 1, text.length);
}

const PYTHON_FORMAT_PREFIX = /(?<!\w)(?:[ft]r?|r[ft])$/i;

/** Just past the Python string whose first quote is at `open`; a string inside the `{...}` of an f-string may use the same quotes. */
function pythonStringEnd(text, open) {
  const isFormat = PYTHON_FORMAT_PREFIX.test(text.slice(Math.max(0, open - 3), open));
  const triple = text[open].repeat(3);
  const close = text.startsWith(triple, open) ? triple : text[open];
  let at = open + close.length;
  while (at < text.length && !text.startsWith(close, at) && (close === triple || text[at] !== "\n")) {
    if (text[at] === "\\") at = pastEscape(text, at);
    else if (isFormat && text.startsWith("{{", at)) at += 2;
    else if (isFormat && text[at] === "{") at = formatFieldEnd(text, at);
    else at++;
  }
  return Math.min(at + close.length, text.length);
}

/** Just past the `{...}` of an f-string that opens at `open`: an expression, then after a `:` outside brackets its format. */
function formatFieldEnd(text, open) {
  let depth = 1;
  let inFormat = false;
  let at = open + 1;
  while (at < text.length) {
    const char = text[at];
    if (inFormat && char === "{") at = formatFieldEnd(text, at);
    else if (!inFormat && (char === "'" || char === '"')) at = pythonStringEnd(text, at);
    else {
      if (char === "}" && (inFormat || depth === 1)) return at + 1;
      if ("([{".includes(char)) depth++;
      else if (")]}".includes(char)) depth--;
      else if (char === ":" && depth === 1) inFormat = true;
      at++;
    }
  }
  return at;
}

function nestedCommentEnd(text, open) {
  let depth = 1;
  let at = open + 2;
  while (at < text.length && depth > 0) {
    if (text.startsWith("(*", at)) {
      depth++;
      at += 2;
    } else if (text.startsWith("*)", at)) {
      depth--;
      at += 2;
    } else at++;
  }
  return at;
}

/** Just past the regular expression whose `/` is at `open`, with its flags, or -1 when it does not close on its line. */
function regexEnd(text, open) {
  let inClass = false;
  let at = open + 1;
  while (at < text.length && !LINE_BREAK.test(text[at]) && (inClass || text[at] !== "/")) {
    if (text[at] === "\\" && !LINE_BREAK.test(text[at + 1])) at++;
    else if (inClass) inClass = text[at] !== "]";
    else inClass = text[at] === "[";
    at++;
  }
  if (text[at] !== "/") return -1;
  at++;
  while (isWordUnit(text[at])) at++;
  return at;
}

/** Where the template text that starts after `open` stops: at its closing backtick, at a `${`, or at the end. */
function templateTextStop(text, open) {
  let at = open + 1;
  while (at < text.length && text[at] !== "`" && !text.startsWith("${", at)) at += text[at] === "\\" ? 2 : 1;
  return Math.min(at, text.length);
}

const WORDS_BEFORE_AN_EXPRESSION = new Set(["return", "typeof", "case", "default", "do", "else", "in", "of", "new", "delete", "void", "throw", "instanceof", "yield", "await"]);
const STATEMENT_HEADS = new Set(["if", "while", "for", "with"]);

/**
 * Reads the tokens of JavaScript or TypeScript to decide whether a `/` divides (`operand` is true: it follows a value) or
 * opens a regular expression, and which `}` ends the `${...}` of a template.
 */
class ScriptReader {
  operand = false;
  #text;
  #lastEnd = 0;
  #operandBefore = false;
  #breakBefore = false;
  #wordStart = 0;
  #property = false;
  #wordBefore = "";
  #headParens = [];
  #objectBraces = [];
  #conditionals = [0];
  #conditionalColon = false;
  #templateDepths = [];
  #templateHead = false;

  constructor(text) {
    this.#text = text;
  }

  get endsTemplateCode() {
    return this.#templateDepths.at(-1) === 0;
  }

  readValue(start, end) {
    this.#breakBefore = this.#breakSince(start);
    this.#operandBefore = this.operand;
    this.operand = true;
    this.#lastEnd = end;
    this.#templateHead = false;
  }

  readTemplateText(start, stop, end) {
    if (this.#text[start] === "}") {
      this.#readUnit(start);
      this.#templateDepths.pop();
    }
    if (this.#text.startsWith("${", stop)) {
      this.#readUnit(stop + 1);
      this.#templateDepths.push(0);
      this.#templateHead = true;
    } else this.readValue(start, end);
  }

  readCode(at) {
    const char = this.#text[at];
    if (this.#templateDepths.length > 0 && (char === "{" || char === "}")) {
      this.#templateDepths[this.#templateDepths.length - 1] += char === "{" ? 1 : -1;
    }
    this.#readUnit(at);
  }

  #breakSince(at) {
    return LINE_BREAK.test(this.#text.slice(this.#lastEnd, at));
  }

  #lastWord() {
    return isWordUnit(this.#text[this.#lastEnd - 1]) ? this.#text.slice(this.#wordStart, this.#lastEnd) : "";
  }

  #readUnit(at) {
    const char = this.#text[at];
    if (isSpace(char)) return;
    const breakSince = this.#breakSince(at);
    if (isWordUnit(char)) this.#readWord(at);
    const operand = this.#endsOperand(at);
    if (char === "(") this.#headParens.push(this.#opensHead());
    else if (char === ")") this.#headParens.pop();
    else if (char === "{") this.#objectBraces.push(this.#opensObject(breakSince));
    else if (char === "}") this.#objectBraces.pop();
    this.#readConditional(at);
    this.#operandBefore = this.operand;
    this.#breakBefore = breakSince;
    this.operand = operand;
    this.#lastEnd = at + 1;
    this.#templateHead = false;
  }

  #readWord(at) {
    const last = this.#lastWord();
    if (last && this.#lastEnd === at) return;
    this.#wordBefore = last;
    this.#property = this.#text[this.#lastEnd - 1] === ".";
    this.#wordStart = at;
  }

  #endsOperand(at) {
    const char = this.#text[at];
    if (isWordUnit(char)) return this.#property || !WORDS_BEFORE_AN_EXPRESSION.has(this.#text.slice(this.#wordStart, at + 1));
    if (char === ")") return this.#headParens.at(-1) !== true;
    if (char === "]") return true;
    if (char === "}") return this.#objectBraces.at(-1) === true;
    if (this.#lastEnd === 0 || this.#lastEnd !== at) return false;
    if (char === ".") return isWordUnit(this.#text[at - 1]) && isDigit(this.#text[this.#wordStart]);
    if ((char === "+" || char === "-") && this.#text[at - 1] === char) return this.#operandBefore && !this.#breakBefore;
    return false;
  }

  #opensHead() {
    if (this.#property) return false;
    const word = this.#lastWord();
    return STATEMENT_HEADS.has(word) || (word === "await" && this.#wordBefore === "for");
  }

  #opensObject(breakSince) {
    if (this.#templateHead) return true;
    if (this.operand || this.#lastEnd === 0) return false;
    const last = this.#text[this.#lastEnd - 1];
    if (";{})".includes(last)) return false;
    if (last === ">" && this.#text[this.#lastEnd - 2] === "=") return false;
    if (last === ":" && !this.#conditionalColon && this.#objectBraces.at(-1) !== true) return false;
    const word = this.#lastWord();
    if ((word === "return" || word === "yield") && !this.#property && breakSince) return false;
    return word !== "do" && word !== "else";
  }

  #readConditional(at) {
    const text = this.#text;
    const char = text[at];
    const innermost = this.#conditionals.length - 1;
    if (char === "?") {
      const isConditional = text[at + 1] !== "?" && text[at - 1] !== "?" && !(text[at + 1] === "." && !isDigit(text[at + 2]));
      if (isConditional) this.#conditionals[innermost]++;
    } else if (char === ":") {
      this.#conditionalColon = this.#conditionals[innermost] > 0;
      if (this.#conditionalColon) this.#conditionals[innermost]--;
    } else if ("([{".includes(char)) this.#conditionals.push(0);
    else if (")]}".includes(char) && innermost > 0) this.#conditionals.pop();
  }
}

function hideInScript(text, hide) {
  const reader = new ScriptReader(text);
  let at = text.startsWith("#!") ? hide(0, indexOrEnd(text, "\n", 0), COMMENT) : 0;
  while (at < text.length) {
    const char = text[at];
    if (text.startsWith("//", at)) at = hide(at, indexOrEnd(text, "\n", at), COMMENT);
    else if (text.startsWith("/*", at)) at = hide(at, pastOrEnd(text, "*/", at + 2), COMMENT);
    else if (char === "'" || char === '"') {
      const end = stringEnd(text, at, { overLines: false });
      reader.readValue(at, end);
      at = hide(at, end, STRING);
    } else if (char === "/" && !reader.operand && regexEnd(text, at) >= 0) {
      const end = regexEnd(text, at);
      reader.readValue(at, end);
      at = hide(at, end, STRING);
    } else if (char === "`" || (char === "}" && reader.endsTemplateCode)) {
      const stop = templateTextStop(text, at);
      const end = Math.min(text.length, stop + (text[stop] === "$" ? 2 : 1));
      reader.readTemplateText(at, stop, end);
      at = hide(at, end, STRING);
    } else reader.readCode(at++);
  }
}

function hideInPython(text, hide) {
  let at = 0;
  while (at < text.length) {
    const char = text[at];
    if (char === "#") at = hide(at, indexOrEnd(text, "\n", at), COMMENT);
    else if (char === "'" || char === '"') at = hide(at, pythonStringEnd(text, at), STRING);
    else at++;
  }
}

const PHP_OPEN = /<\?(?:php(?=\s|$)|=)/gi;
const PHP_LINE_COMMENT_END = /[\n\r]|\?>|$/g;
const HEREDOC_OPEN = /<<<[ \t]*(["']?)([A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)\1(?=[\r\n])/y;

const matchFrom = (pattern, text, at) => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};

function heredocEnd(text, open) {
  const body = open.index + open[0].length;
  const close = matchFrom(new RegExp(`[\\n\\r][ \\t]*${open[2]}(?![\\w\\u0080-\\uffff])`, "g"), text, body);
  return close ? close.index + close[0].length : text.length;
}

function hideInPhp(text, hide) {
  const hideHtml = (from) => {
    const open = matchFrom(PHP_OPEN, text, from);
    return hide(from, open ? open.index + open[0].length : text.length, COMMENT);
  };
  let at = hideHtml(0);
  while (at < text.length) {
    const char = text[at];
    if (text.startsWith("?>", at)) at = hideHtml(at);
    else if (text.startsWith("//", at) || (char === "#" && text[at + 1] !== "[")) {
      at = hide(at, matchFrom(PHP_LINE_COMMENT_END, text, at).index, COMMENT);
    } else if (text.startsWith("/*", at)) at = hide(at, pastOrEnd(text, "*/", at + 2), COMMENT);
    else if (char === "'" || char === '"' || char === "`") at = hide(at, stringEnd(text, at, { overLines: true }), STRING);
    else {
      const heredoc = matchFrom(HEREDOC_OPEN, text, at);
      at = heredoc ? hide(at, heredocEnd(text, heredoc), STRING) : at + 1;
    }
  }
}

function hideInTla(text, hide) {
  let at = 0;
  while (at < text.length) {
    if (text.startsWith("\\*", at)) at = hide(at, indexOrEnd(text, "\n", at), COMMENT);
    else if (text.startsWith("(*", at)) at = hide(at, nestedCommentEnd(text, at), COMMENT);
    else if (text[at] === '"') at = hide(at, stringEnd(text, at, { overLines: false }), STRING);
    else at++;
  }
}

const READERS = { javascript: hideInScript, typescript: hideInScript, python: hideInPython, php: hideInPhp, tla: hideInTla };

/** For each character of `text`: 0 for code, or COMMENT or STRING. */
function hiddenParts(text, language) {
  const hidden = new Uint8Array(text.length);
  READERS[language](text, (start, end, part) => {
    hidden.fill(part, start, end);
    return end;
  });
  return hidden;
}

const spacedAngle = (text, index, original) =>
  (original !== "<" && original !== ">") || isSpace(text[index - 1]) || isSpace(text[index + 1]);

/** A `+` beside a string literal joins text, and `-` there means nothing; a literal's own member, as in `"ab".length`, is no text. */
function addsNumbers(text, index, original) {
  if (original !== "+" && original !== "+=") return true;
  const isQuote = (char) => char !== undefined && "\"'`".includes(char);
  let before = index - 1;
  while (isSpace(text[before])) before--;
  if (isQuote(text[before])) return false;
  let after = index + original.length;
  while (isSpace(text[after])) after++;
  if (!isQuote(text[after])) return true;
  const end = stringEnd(text, after, { overLines: true });
  return text[end] === "." || text[end] === "[";
}

const movedByOne = (digits) => {
  const value = BigInt(digits);
  return value === 0n ? ["1"] : [String(value + 1n), String(value - 1n)];
};
const NUMBERS = { kind: "number", pattern: /(?<![\w$'])(?<!\d\.)\d+(?!\w|\.\d)/g, replacements: movedByOne };

const rule = (kind, pattern, table, keep) => ({ kind, pattern, replacements: (original) => [table[original]], keep });

const ARITHMETIC = { "+": "-", "-": "+", "*": "+", "%": "*" };
const STEPS = { "++": "--", "--": "++", "+=": "-=", "-=": "+=" };

// In every pattern the longer operators come first, so that `<=` is never read as `<`.
const SCRIPT_RULES = [
  rule("comparison", /(?<![<>=!&|+\-*/%^])(?:===|!==|<=|>=|==|!=|<|>)(?![<>=])/g, { "===": "!==", "!==": "===", "<=": "<", ">=": ">", "<": "<=", ">": ">=", "==": "!=", "!=": "==" }, spacedAngle),
  rule("arithmetic", /(?<![+\-*/%=<>!&|^])[+\-*%](?![+\-*/%=>&|])/g, ARITHMETIC, addsNumbers),
  rule("arithmetic", /\+\+|--|\+=|-=/g, STEPS, addsNumbers),
  rule("logical", /&&|\|\|/g, { "&&": "||", "||": "&&" }),
  rule("boolean", /(?<![\w$])(?:true|false)(?![\w$])/g, { true: "false", false: "true" }),
  rule("negation", /(?<![\w)\]!])!(?=[A-Za-z_$(])/g, { "!": "" }),
  NUMBERS,
];

const RULES = {
  javascript: SCRIPT_RULES,
  typescript: SCRIPT_RULES,
  php: SCRIPT_RULES,
  python: [
    rule("comparison", /(?<![<>=!-])(?:<=|>=|==|!=|<|>)(?![<>=])/g, { "<=": "<", ">=": ">", "<": "<=", ">": ">=", "==": "!=", "!=": "==" }),
    rule("arithmetic", /(?<![+\-*/%=<>!&|^])[+\-*%](?![+\-*/%=>&|])/g, ARITHMETIC),
    rule("arithmetic", /\+=|-=/g, STEPS),
    rule("logical", /\b(?:and|or)\b/g, { and: "or", or: "and" }),
    rule("boolean", /\b(?:True|False)\b/g, { True: "False", False: "True" }),
    rule("negation", /\bnot /g, { "not ": "" }),
    NUMBERS,
  ],
  tla: [
    rule("comparison", /=<|<=(?!>)|>=|\\leq|\\geq|(?<![=<>\\#/~[])=(?![=<>])|#|(?<![=<\\-])<(?![=<>-])|(?<![=<>~|-])>(?![=>])/g, { "=<": "<", "<=": "<", ">=": ">", "\\leq": "<", "\\geq": ">", "=": "#", "#": "=", "<": "<=", ">": ">=" }),
    rule("arithmetic", /(?<![+\-*\\/%=<>!&|^:])(?:[+*%]|-(?![->]))(?![+\-*/%=>&|\\])/g, ARITHMETIC),
    rule("logical", /\/\\|\\\//g, { "/\\": "\\/", "\\/": "/\\" }),
    rule("boolean", /\b(?:TRUE|FALSE)\b/g, { TRUE: "FALSE", FALSE: "TRUE" }),
    rule("negation", /~(?=[\s(A-Za-z])/g, { "~": "" }),
    NUMBERS,
  ],
};

function* sitesOf(text, language) {
  for (const { kind, pattern, replacements, keep } of RULES[language]) {
    for (const { 0: original, index } of text.matchAll(pattern)) {
      if (!keep || keep(text, index, original)) yield { kind, start: index, original, replacements: replacements(original) };
    }
  }
}

/** A TLA+ text of the same length in which comments are blank and strings are only quotes. */
const visibleTla = (text, hidden) =>
  text.replace(/[^\n]/g, (char, at) => (hidden[at] === COMMENT ? " " : hidden[at] === STRING ? '"' : char));

const TLA_WORDS_BEFORE_AN_EXPRESSION = new Set(["IF", "THEN", "ELSE", "LET", "IN", "CASE", "ASSUME", "ASSUMPTION", "AXIOM", "THEOREM", "ENABLED", "UNCHANGED", "DOMAIN", "SUBSET", "UNION"]);

/** Whether a value ends just before `at`, so that a `/\` or `\/` there joins two values and opens no list. */
function valueEndsBefore(visible, at) {
  let last = at - 1;
  while (isSpace(visible[last])) last--;
  if (last < 0) return false;
  if (/\w/.test(visible[last])) {
    let start = last;
    while (start > 0 && /\w/.test(visible[start - 1])) start--;
    return visible[start - 1] !== "\\" && !TLA_WORDS_BEFORE_AN_EXPRESSION.has(visible.slice(start, last + 1));
  }
  if (visible[last] === "]") return visible[last - 1] !== "[";
  if (visible[last] === ">") return visible[last - 1] === ">";
  return "')}\"@".includes(visible[last]);
}

const firstBullets = (visible) =>
  new Set([...visible.matchAll(/\/\\|\\\//g)].map((bullet) => bullet.index).filter((at) => !valueEndsBefore(visible, at)));

function* droppedConditions(text, hidden, first) {
  for (const { 0: line, 1: indent, index } of text.matchAll(/^([^\S\n]*)\/\\[^\n]*\n?/gm)) {
    const bullet = index + indent.length;
    const newline = index + line.length - 1;
    const endsInComment = text[newline] === "\n" && hidden[newline];
    if (!hidden[bullet] && !endsInComment && !first.has(bullet)) yield { kind: "condition", start: index, original: line, replacements: [""] };
  }
}

const STANDARD_MODULES = new Set(["Naturals", "Integers", "Reals", "Sequences", "FiniteSets", "Bags", "TLC", "TLCExt"]);
const TLA_NAME = /[A-Za-z_]\w*/g;
const namesIn = (visible) => visible.match(TLA_NAME) ?? [];
const listAfter = (visible, keyword) =>
  [...visible.matchAll(new RegExp(`\\b${keyword}\\s+(\\w+(?:\\s*,\\s*\\w+)*)`, "g"))].flatMap((list) => namesIn(list[1]));

/** The definitions that stand outside every LET, each with its name, its extent and the text after its `==`. */
function definitionsOf(visible) {
  const heads = [...visible.matchAll(/^([^\S\n]*)\w.*?(?<!=)==(?!=)/gm)];
  if (heads.length === 0) return [];
  const indent = Math.min(...heads.map((head) => head[1].length));
  const starts = [...visible.matchAll(new RegExp(`^[^\\S\\n]{${indent}}(?=\\w|-{4}|={4})`, "gm"))].map((start) => start.index);
  return starts.flatMap((start, which) => {
    const end = starts[which + 1] ?? visible.length;
    const definition = /^\s*(?:LOCAL\s+)?(\w+)[\s\S]*?(?<!=)==(?!=)/.exec(visible.slice(start, end));
    return definition ? [{ name: definition[1], start, end, body: visible.slice(start + definition[0].length, end) }] : [];
  });
}

const CHANGES_STATE = /'|\bUNCHANGED\b|\w!\w/;
const UNCHANGED_PART = /\bUNCHANGED[\s(]*(<<[\s\S]*?>>(?:[\s,]*>>)*|\w+)/g;

/** The definitions whose whole effect is that every variable keeps its value. */
function idleDefinitions(visible) {
  const definitions = definitionsOf(visible);
  const bodies = new Map(definitions.map(({ name, body }) => [name, body]));
  const variables = listAfter(visible, "VARIABLES?");
  const hasAllVariables = listAfter(visible, "EXTENDS").every((name) => STANDARD_MODULES.has(name));

  const actions = new Set();
  for (let known = -1; known < actions.size;) {
    known = actions.size;
    for (const [name, body] of bodies) {
      if (CHANGES_STATE.test(body) || namesIn(body).some((used) => actions.has(used))) actions.add(name);
    }
  }

  const expanded = (names, seen = new Set()) => {
    for (const name of names) {
      if (seen.has(name)) continue;
      seen.add(name);
      expanded(namesIn(bodies.get(name) ?? ""), seen);
    }
    return seen;
  };
  const isEveryVariable = (names) => {
    const held = expanded(names);
    if (held.has("vars") && !bodies.has("vars")) return true;
    return hasAllVariables && variables.length > 0 && variables.every((name) => held.has(name));
  };

  return definitions.filter(({ body }) => {
    const unchanged = [...body.matchAll(UNCHANGED_PART)].map((part) => namesIn(part[1]));
    if (unchanged.length === 0) return false;
    const rest = body.replace(UNCHANGED_PART, " ");
    if (CHANGES_STATE.test(rest) || namesIn(rest).some((name) => actions.has(name))) return false;
    const branches = /\\\/|\b(?:IF|CASE)\b|=>/.test(rest);
    if (branches) return hasAllVariables && unchanged.every(isEveryVariable);
    return isEveryVariable(unchanged.flat());
  });
}

/** TLC reads no text outside `---- MODULE ... ====`. */
function hideOutsideModule(visible, hidden) {
  const marks = [...visible.matchAll(/-{4,}[^\S\n]*MODULE\b|^[^\S\n]*={4,}/gm)];
  if (!marks.some((mark) => mark[0].endsWith("MODULE"))) return;
  let depth = 0;
  let outsideFrom = 0;
  for (const mark of marks) {
    if (mark[0].endsWith("MODULE")) {
      if (depth++ === 0) hidden.fill(COMMENT, outsideFrom, mark.index);
    } else if (depth > 0 && --depth === 0) outsideFrom = mark.index + mark[0].length;
  }
  if (depth === 0) hidden.fill(COMMENT, outsideFrom);
}

/** The sites of a TLA+ text without those that cannot change what the model means. */
function tlaSites(text, hidden) {
  hideOutsideModule(visibleTla(text, hidden), hidden);
  const visible = visibleTla(text, hidden);
  const first = firstBullets(visible);
  const idle = idleDefinitions(visible);
  return [...sitesOf(text, "tla"), ...droppedConditions(text, hidden, first)].filter(({ kind, start }) =>
    !(kind === "logical" && first.has(start)) && !idle.some((definition) => definition.start <= start && start < definition.end));
}

const isCode = (hidden, { kind, start, original }) =>
  kind === "condition" || (!hidden[start] && !hidden[start + original.length - 1]);

/**
 * Every change the rules make to `text`, in file order. `lines` (line numbers, from 1) keeps only the changes that start on
 * those lines, with the ids they have in the whole list. `start` and `end` are offsets into `text`; `before` and `after` are
 * the changed line without its newline, and a dropped line has an empty `after`.
 */
export function mutationsOf(text, language, { lines } = {}) {
  if (!Object.hasOwn(RULES, language ?? "")) throw new Error(`no mutation rules for the language ${language}`);
  const hidden = hiddenParts(text, language);
  const sites = (language === "tla" ? tlaSites(text, hidden) : [...sitesOf(text, language)])
    .filter((site) => isCode(hidden, site))
    .sort((left, right) => left.start - right.start);
  const wanted = lines && new Set(lines);

  const changes = [];
  let line = 1;
  let lineStart = 0;
  for (const { kind, start, original, replacements } of sites) {
    for (let next = text.indexOf("\n", lineStart); next >= 0 && next < start; next = text.indexOf("\n", lineStart)) {
      line++;
      lineStart = next + 1;
    }
    if (wanted && !wanted.has(line)) continue;
    const column = start - lineStart + 1;
    const end = start + original.length;
    const before = text.slice(lineStart, indexOrEnd(text, "\n", lineStart));
    replacements.forEach((replacement, which) => {
      changes.push({
        id: `${kind}@${line}:${column}${replacements.length > 1 ? `.${which + 1}` : ""}`,
        kind, line, column, start, end, original, replacement, before,
        after: kind === "condition" ? "" : before.slice(0, column - 1) + replacement + before.slice(end - lineStart),
      });
    });
  }
  return changes;
}

/** `text` with one change made. */
export const applyMutation = (text, { start, end, replacement }) => text.slice(0, start) + replacement + text.slice(end);

function numbersFrom(seed) {
  let state = 2166136261;
  for (const char of String(seed)) state = Math.imul(state ^ char.codePointAt(0), 16777619) >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return (mixed ^ (mixed >>> 14)) >>> 0;
  };
}

/** `changes` in the order `seed` gives them, as a new list: one change of each kind first, then the rest. */
export function orderOf(changes, seed) {
  const next = numbersFrom(seed);
  const shuffled = changes
    .map((change, index) => ({ change, index, key: next() }))
    .sort((left, right) => left.key - right.key || left.index - right.index)
    .map(({ change }) => change);
  const firstOfKind = new Map();
  for (const change of shuffled) if (!firstOfKind.has(change.kind)) firstOfKind.set(change.kind, change);
  const first = new Set(firstOfKind.values());
  return [...first, ...shuffled.filter((change) => !first.has(change))];
}
