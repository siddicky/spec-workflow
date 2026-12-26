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

const SCRIPT_LANGUAGES = new Set(["javascript", "typescript"]);

const COMMENT = 1;
const STRING = 2;

const SPACE = /\s/;
const SCRIPT_LINE_BREAK = /[\n\r\u2028\u2029]/;
const LINE_BREAK = /[\n\r]/;
const WORD_UNIT = /[^\s!"#%&'()*+,\-./:;<=>?@[\\\]^`{|}~]/;
const isSpace = (char) => char !== undefined && SPACE.test(char);
const isWordUnit = (char) => char !== undefined && WORD_UNIT.test(char);

const matchFrom = (pattern, text, at) => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};
const lineEnd = (text, from) => matchFrom(/[\n\r]|$/g, text, from).index;
const scriptLineEnd = (text, from) => matchFrom(/[\n\r\u2028\u2029]|$/g, text, from).index;

const indexOrEnd = (text, needle, from) => {
  const found = text.indexOf(needle, from);
  return found < 0 ? text.length : found;
};
const pastOrEnd = (text, needle, from) => Math.min(text.length, indexOrEnd(text, needle, from) + needle.length);
const pastEscape = (text, at) => at + (text.startsWith("\r\n", at + 1) ? 3 : 2);

function stringEnd(text, open, { overLines }) {
  let at = open + 1;
  while (at < text.length && text[at] !== text[open] && (overLines || !LINE_BREAK.test(text[at]))) {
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
  while (at < text.length && !text.startsWith(close, at) && (close === triple || !LINE_BREAK.test(text[at]))) {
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
    else if (!inFormat && char === "#") at = lineEnd(text, at);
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
  while (at < text.length && !SCRIPT_LINE_BREAK.test(text[at]) && (inClass || text[at] !== "/")) {
    if (text[at] === "\\" && !SCRIPT_LINE_BREAK.test(text[at + 1])) at++;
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

const WORDS_BEFORE_AN_EXPRESSION = new Set(["return", "typeof", "case", "default", "do", "else", "in", "new", "delete", "void", "throw", "instanceof", "yield", "await", "extends"]);
const WHOLE_STATEMENTS = new Set(["break", "continue", "debugger"]);
const WORDS_BEFORE_A_STATEMENT = new Set(["do", "else", "default"]);
const STATEMENT_PREFIXES = new Set(["export", "async", "declare", "abstract"]);
const STATEMENT_HEADS = new Set(["if", "while", "for", "with"]);
const DECLARATIONS = new Set(["const", "let", "var"]);
const SCRIPT_TOKEN = new RegExp(String.raw`\d(?:${WORD_UNIT.source})*(?:\.(?!\.)(?:${WORD_UNIT.source})*)?|(?:${WORD_UNIT.source})+|\+\+|--|=>|\?\?|\?\.(?!\d)|\.{3}|[^]`, "y");

/**
 * Reads the tokens of JavaScript or TypeScript to decide whether a `/` divides (it follows a value) or opens a regular
 * expression, and which `}` ends the `${...}` of a template.
 */
class ScriptReader {
  #text;
  #frames = [{ open: "", conditionals: 0 }];
  #last = { text: ";", end: 0 };
  #beforeLast = { text: ";", end: 0 };

  constructor(text) {
    this.#text = text;
  }

  get endsTemplateCode() {
    return this.#frames.at(-1).open === "${";
  }

  /** Whether a `/` at `at` may open a regular expression. After a `}` and a line break that depends on types and is not told apart. */
  mayOpenRegex(at) {
    return !this.#last.isValue || (this.#last.text === "}" && this.#breaksBefore(at));
  }

  readValue(start, end) {
    this.#push({ text: this.#text.slice(start, end), end, isValue: true });
  }

  readTemplateText(start, stop, end) {
    if (this.#text[start] === "}") this.#frames.pop();
    if (!this.#text.startsWith("${", stop)) return this.readValue(start, end);
    this.#frames.push({ open: "${", conditionals: 0 });
    this.#push({ text: "${", end });
  }

  /** Reads the token at `start` and returns where it ends. */
  readToken(start) {
    const text = matchFrom(SCRIPT_TOKEN, this.#text, start)[0];
    const end = start + text.length;
    if (isSpace(text)) return end;
    const token = { text, end };
    const onNewLine = this.#breaksBefore(start);
    if (isWordUnit(text[0])) this.#readWord(token, onNewLine);
    else this.#readPunctuator(token, onNewLine);
    this.#push(token);
    return end;
  }

  #push(token) {
    this.#beforeLast = this.#last;
    this.#last = token;
  }

  #breaksBefore(at) {
    return SCRIPT_LINE_BREAK.test(this.#text.slice(this.#last.end, at));
  }

  #readWord(token, onNewLine) {
    const last = this.#last;
    const { text } = token;
    token.isMember = last.text === "." || last.text === "?.";
    token.startsStatement = this.#startsStatement(onNewLine);
    if (token.isMember) {
      token.isValue = true;
      return;
    }
    const isLabel = !onNewLine && last.endsStatement && last.text !== "debugger";
    token.endsStatement = isLabel || WHOLE_STATEMENTS.has(text);
    token.isValue = !token.endsStatement && !WORDS_BEFORE_AN_EXPRESSION.has(text) && !(text === "of" && this.#isBetweenNameAndList());
    if (text === "function" || text === "class") this.#frames.at(-1).awaitedBody = { isValue: !token.startsStatement };
  }

  #isBetweenNameAndList() {
    const last = this.#last;
    return this.#frames.at(-1).head === "for" && (last.isValue || last.text === "}") && !DECLARATIONS.has(last.text);
  }

  #startsStatement(onNewLine) {
    const { text, isValue, isMember, endsStatement, isLabelColon, startsStatement } = this.#last;
    if (endsStatement || (isValue && onNewLine)) return true;
    if (isValue) return !isMember && STATEMENT_PREFIXES.has(text) && startsStatement;
    if (text === "{") return !this.#frames.at(-1).isObject;
    return text === ";" || text === "}" || text === ")" || isLabelColon || WORDS_BEFORE_A_STATEMENT.has(text);
  }

  #readPunctuator(token, onNewLine) {
    const { text } = token;
    const last = this.#last;
    const frame = this.#frames.at(-1);
    if (text === "(") this.#frames.push({ open: text, conditionals: 0, head: this.#statementHead() });
    else if (text === "[") this.#frames.push({ open: text, conditionals: 0 });
    else if (text === "{") this.#frames.push(this.#braces(onNewLine));
    else if (text === ")") token.isValue = !this.#leave().head;
    else if (text === "]") {
      this.#leave();
      token.isValue = true;
    } else if (text === "}") token.isValue = this.#leave().isValue === true;
    else if (text === "++" || text === "--" || text === "!") token.isValue = last.isValue === true && !onNewLine;
    else if (text === "?") frame.conditionals++;
    else if (text === ":") {
      const isConditional = frame.conditionals > 0;
      if (isConditional) frame.conditionals--;
      token.isLabelColon = !isConditional && !frame.isObject;
    } else if (text === ";") frame.awaitedBody = undefined;
  }

  #leave() {
    return this.#frames.length > 1 ? this.#frames.pop() : {};
  }

  #statementHead() {
    const { text, isMember } = this.#last;
    if (isMember) return "";
    if (text === "await" && this.#beforeLast.text === "for") return "for";
    return STATEMENT_HEADS.has(text) ? text : "";
  }

  #braces(onNewLine) {
    const frame = this.#frames.at(-1);
    const { text, isValue } = this.#last;
    const braces = { open: "{", conditionals: 0 };
    if (frame.awaitedBody && (isValue || text === ">")) {
      braces.isValue = frame.awaitedBody.isValue;
      frame.awaitedBody = undefined;
    } else {
      braces.isObject = this.#opensObject(onNewLine) || (frame.awaitedBody !== undefined && text === ":");
      braces.isValue = braces.isObject;
    }
    return braces;
  }

  #opensObject(onNewLine) {
    const { text, isValue, endsStatement, isLabelColon } = this.#last;
    if (isValue || endsStatement || isLabelColon) return false;
    if ((text === "return" || text === "yield") && onNewLine) return false;
    return ![";", "{", "}", ")", "=>", "do", "else"].includes(text);
  }
}

function hideInScript(text, hide) {
  const reader = new ScriptReader(text);
  let at = text.startsWith("#!") ? hide(0, scriptLineEnd(text, 0), COMMENT) : 0;
  while (at < text.length) {
    const char = text[at];
    if (text.startsWith("//", at)) at = hide(at, scriptLineEnd(text, at), COMMENT);
    else if (text.startsWith("/*", at)) at = hide(at, pastOrEnd(text, "*/", at + 2), COMMENT);
    else if (char === "'" || char === '"') {
      const end = stringEnd(text, at, { overLines: false });
      reader.readValue(at, end);
      at = hide(at, end, STRING);
    } else if (char === "/" && reader.mayOpenRegex(at) && regexEnd(text, at) >= 0) {
      const end = regexEnd(text, at);
      reader.readValue(at, end);
      at = hide(at, end, STRING);
    } else if (char === "`" || (char === "}" && reader.endsTemplateCode)) {
      const stop = templateTextStop(text, at);
      const end = Math.min(text.length, stop + (text[stop] === "$" ? 2 : 1));
      reader.readTemplateText(at, stop, end);
      at = hide(at, end, STRING);
    } else at = reader.readToken(at);
  }
}

function hideInPython(text, hide) {
  let at = 0;
  while (at < text.length) {
    const char = text[at];
    if (char === "#") at = hide(at, lineEnd(text, at), COMMENT);
    else if (char === "'" || char === '"') at = hide(at, pythonStringEnd(text, at), STRING);
    else at++;
  }
}

const PHP_OPEN = /<\?(?:php(?=\s|$)|=)/gi;
const PHP_LINE_COMMENT_END = /[\n\r]|\?>|$/g;
const HEREDOC_OPEN = /<<<[ \t]*(["']?)([A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)\1(?=[\r\n])/y;

/** Just past the `{$...}` or `${...}` at `open`: PHP code that runs to its own closing brace and may hold strings and comments. */
function phpInterpolationEnd(text, open) {
  let depth = 0;
  let at = open;
  while (at < text.length) {
    const hidden = phpHiddenAt(text, at);
    if (hidden) {
      at = hidden.end;
      continue;
    }
    if (text[at] === "{") depth++;
    else if (text[at] === "}" && --depth === 0) return at + 1;
    at++;
  }
  return at;
}

/** One step through text in which PHP fills in values: past an escape, an interpolation or a single character. */
function pastPhpText(text, at) {
  if (text[at] === "\\") return pastEscape(text, at);
  if (text.startsWith("{$", at)) return phpInterpolationEnd(text, at);
  if (text.startsWith("${", at)) return phpInterpolationEnd(text, at + 1);
  return at + 1;
}

function phpStringEnd(text, open) {
  if (text[open] === "'") return stringEnd(text, open, { overLines: true });
  let at = open + 1;
  while (at < text.length && text[at] !== text[open]) at = pastPhpText(text, at);
  return Math.min(at + 1, text.length);
}

function heredocEnd(text, { 0: head, 1: quote, 2: label, index }) {
  const close = new RegExp(`[ \\t]*${label}(?![\\w\\u0080-\\uffff])`, "y");
  let at = index + head.length;
  while (at < text.length) {
    const closing = LINE_BREAK.test(text[at - 1]) && matchFrom(close, text, at);
    if (closing) return at + closing[0].length;
    at = quote === "'" ? at + 1 : pastPhpText(text, at);
  }
  return text.length;
}

/** The comment or string of PHP code that starts at `at`, or null. */
function phpHiddenAt(text, at) {
  const char = text[at];
  if (text.startsWith("//", at) || (char === "#" && text[at + 1] !== "[")) {
    return { end: matchFrom(PHP_LINE_COMMENT_END, text, at).index, part: COMMENT };
  }
  if (text.startsWith("/*", at)) return { end: pastOrEnd(text, "*/", at + 2), part: COMMENT };
  if (char === "'" || char === '"' || char === "`") return { end: phpStringEnd(text, at), part: STRING };
  const heredoc = matchFrom(HEREDOC_OPEN, text, at);
  return heredoc && { end: heredocEnd(text, heredoc), part: STRING };
}

function hideInPhp(text, hide) {
  const hideHtml = (from) => {
    const open = matchFrom(PHP_OPEN, text, from);
    return hide(from, open ? open.index + open[0].length : text.length, COMMENT);
  };
  let at = hideHtml(0);
  while (at < text.length) {
    if (text.startsWith("?>", at)) at = hideHtml(at);
    else {
      const hidden = phpHiddenAt(text, at);
      at = hidden ? hide(at, hidden.end, hidden.part) : at + 1;
    }
  }
}

function hideInTla(text, hide) {
  let at = 0;
  while (at < text.length) {
    if (text.startsWith("\\*", at)) at = hide(at, lineEnd(text, at), COMMENT);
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

/** The lines of `text`: `end` is where the text of a line stops, `next` where the next line starts. */
function linesOf(text, language) {
  const breaks = SCRIPT_LANGUAGES.has(language) ? /\r\n|[\n\r\u2028\u2029]/g : /\r\n|[\n\r]/g;
  const lines = [];
  let start = 0;
  for (const { 0: found, index } of text.matchAll(breaks)) {
    lines.push({ start, end: index, next: index + found.length });
    start = index + found.length;
  }
  return [...lines, { start, end: text.length, next: text.length }];
}

/** A TLA+ text of the same length in which comments are blank and strings are only quotes. */
const visibleTla = (text, hidden) =>
  text.replace(/[^\n\r]/g, (char, at) => (hidden[at] === COMMENT ? " " : hidden[at] === STRING ? '"' : char));

const TLA_TOKEN = /\/\\|\\\/|\\\\|\\[A-Za-z]+|-{4,}|={4,}|<(?:\d+|[*+])>\w*\.*|-\+->|\|->|<=>|::=|\.{2,3}|==|=>|=<|<=|>=|\/=|<<|>>|->|<-|~>|<>|\[\]|::|:=|:>|\^[+*#]|-\.|\w+|"+|\S/g;
const TLA_TAB = 8;

const TLA_UNITS = new Set(["ASSUME", "ASSUMPTION", "AXIOM", "CONSTANT", "CONSTANTS", "COROLLARY", "EXTENDS", "INSTANCE", "LEMMA", "LOCAL", "PROPOSITION", "RECURSIVE", "THEOREM", "VARIABLE", "VARIABLES"]);
const TLA_RESERVED = new Set([...TLA_UNITS, "ACTION", "BY", "CASE", "CHOOSE", "DEF", "DEFINE", "DEFS", "DOMAIN", "ELSE", "ENABLED", "EXCEPT", "HAVE", "HIDE", "IF", "IN", "LAMBDA", "LET", "MODULE", "NEW", "OBVIOUS", "OMITTED", "ONLY", "OTHER", "PICK", "PROOF", "PROVE", "QED", "STATE", "SUBSET", "SUFFICES", "TAKE", "TEMPORAL", "THEN", "UNCHANGED", "UNION", "USE", "WITH", "WITNESS"]);
const TLA_BINDERS = new Set(["\\E", "\\A", "\\EE", "\\AA", "CHOOSE", "LAMBDA"]);
const TLA_OPENING = { ")": "(", "]": "[", "}": "{", ">>": "<<" };
const TLA_BRACKETS = new Set(Object.values(TLA_OPENING));

const isTlaName = (token) => token !== undefined && /^\w*[A-Za-z]\w*$/.test(token.text) && !TLA_RESERVED.has(token.text);
const endsTlaValue = (token) => token !== undefined && !TLA_RESERVED.has(token.text) && /^(?:\w+|"+|[)\]}'@]|>>|\^[+*#])$/.test(token.text);
const isJunction = ({ text }) => text === "/\\" || text === "\\/";

/** The tokens of a TLA+ text, each with the column TLA+ aligns by, in which a tab reaches to the next multiple of eight. */
function tlaTokens(visible) {
  return linesOf(visible, "tla").flatMap(({ start, end }, line) => {
    const shown = visible.slice(start, end);
    let tabs = 0;
    let read = 0;
    return [...shown.matchAll(TLA_TOKEN)].map(({ 0: text, index }) => {
      for (; read < index; read++) if (shown[read] === "\t") tabs += TLA_TAB - 1 - ((read + tabs) % TLA_TAB);
      return { text, start: start + index, end: start + index + text.length, line, column: index + tabs };
    });
  });
}

/**
 * Reads how TLA+ groups its tokens. A `/\` or `\/` where an expression starts opens a list; the same token in the same column
 * is its next bullet, and any token that stands in that column or left of it, or that closes something opened before the list, ends it.
 * Positions are indexes into `tokens`, and every `to` is the first position past the part.
 */
class TlaReader {
  lists = [];
  scopes = [{ definitions: [] }];
  #open = [];

  constructor(visible) {
    this.tokens = tlaTokens(visible);
    this.tokens.forEach((token, at) => this.#read(token, at));
    this.#endUnit(0, this.tokens.length);
  }

  #read(token, at) {
    const reached = this.#open.findIndex(({ list }) => list && list.column >= token.column);
    if (reached >= 0) {
      const { list } = this.#open[reached];
      const isNextBullet = list.column === token.column && list.operator === token.text;
      this.#closeFrom(isNextBullet ? reached + 1 : reached, at);
      if (isNextBullet) {
        list.items.at(-1).to = at;
        list.items.push({ from: at });
        return;
      }
    }

    const { text } = token;
    if (isJunction(token) && !endsTlaValue(this.tokens[at - 1])) {
      token.list = { operator: text, column: token.column, items: [{ from: at }] };
      this.lists.push(token.list);
      this.#open.push({ token, at, list: token.list });
    } else if (TLA_BRACKETS.has(text) || TLA_BINDERS.has(text) || text === "IF") this.#open.push({ token, at });
    else if (text === "CASE") {
      token.arms = [];
      this.#open.push({ token, at });
    } else if (text === "LET") {
      token.scope = { definitions: [], outer: this.#unit().scope };
      this.scopes.push(token.scope);
      this.#open.push({ token, at });
    } else if (Object.hasOwn(TLA_OPENING, text)) this.#closeBracket(token, at);
    else if (text === "THEN") this.#continue(at, (opened) => opened.text === "IF" && !opened.then, (opened) => { opened.then = at; });
    else if (text === "ELSE") this.#continue(at, (opened) => opened.then && !opened.else, (opened) => { opened.else = at; });
    else if (text === "IN") {
      this.#continue(at, (opened) => opened.scope && !opened.in, (opened) => {
        this.#endDefinition(opened.scope, at);
        opened.in = at;
      });
    } else if (text === "->") this.#continue(at, (opened) => opened.arms, (opened) => opened.arms.push({ from: at + 1 }));
    else if (text === "[]" && endsTlaValue(this.tokens[at - 1])) this.#continue(at, (opened) => opened.arms, (opened) => this.#endArm(opened, at));
    else if (text === ",") this.#continue(at, (opened) => TLA_BINDERS.has(opened.text) && !opened.colon);
    else if (text === ":") this.#continue(at, (opened) => TLA_BINDERS.has(opened.text) && !opened.colon, (opened) => { opened.colon = at; });
    else if (text === "==") this.#startDefinition(at);
    else if (TLA_UNITS.has(text) || /^(?:-{4,}|={4,})$/.test(text)) this.#endUnit(this.#unit().depth, at);
  }

  #closeFrom(depth, at) {
    for (const { token, list } of this.#open.splice(depth)) {
      if (list) list.items.at(-1).to = at;
      if (token.arms) this.#endArm(token, at);
      if (token.scope && !token.in) this.#endDefinition(token.scope, at);
    }
  }

  #endArm({ arms }, at) {
    if (arms.length > 0) arms.at(-1).to ??= at;
  }

  /** Ends what was opened inside the innermost construct that `accepts` takes, or inside the bracket around this place. */
  #continue(at, accepts, note) {
    const depth = this.#open.findLastIndex(({ token }) => accepts(token) || TLA_BRACKETS.has(token.text));
    if (depth < 0) return;
    const { token } = this.#open[depth];
    if (accepts(token)) {
      this.#closeFrom(depth + 1, at);
      note?.(token);
    } else if ([",", ":"].includes(this.tokens[at].text)) this.#closeFrom(depth + 1, at);
  }

  #closeBracket(closing, at) {
    const depth = this.#open.findLastIndex(({ token }) => TLA_BRACKETS.has(token.text));
    if (depth < 0 || this.#open[depth].token.text !== TLA_OPENING[closing.text]) return;
    const opening = this.#open[depth];
    this.#closeFrom(depth, at);
    opening.token.match = at;
    closing.match = opening.at;
  }

  /** The scope that takes the next definition, and how many open constructs hold it. */
  #unit() {
    const depth = this.#open.findLastIndex(({ token }) => token.scope && !token.in);
    return depth < 0 ? { scope: this.scopes[0], depth: 0 } : { scope: this.#open[depth].token.scope, depth: depth + 1 };
  }

  #endUnit(depth, at) {
    this.#closeFrom(depth, at);
    this.#endDefinition(this.#unit().scope, at);
  }

  #endDefinition({ definitions }, at) {
    if (definitions.length > 0) definitions.at(-1).to ??= at;
  }

  #startDefinition(at) {
    const { scope, depth } = this.#unit();
    const definition = this.#headBefore(at);
    this.#endUnit(depth, definition.head);
    scope.definitions.push({ ...definition, from: at + 1, scope });
  }

  /** The head that ends before the `==` at `at`. The head of an operator such as `a ++ b` has no name and starts on its line. */
  #headBefore(at) {
    const { tokens } = this;
    const hasParameters = [")", "]"].includes(tokens[at - 1]?.text);
    const head = hasParameters ? (tokens[at - 1].match ?? 0) - 1 : at - 1;
    const before = tokens[head - 1];
    const isPlain = !before || endsTlaValue(before) || TLA_RESERVED.has(before.text) || /^(?:-{4,}|={4,})$/.test(before.text);
    if (isTlaName(tokens[head]) && isPlain) return { name: tokens[head].text, head, hasParameters };
    return { head: tokens.findIndex(({ line }) => line === tokens[at].line) };
  }
}

/** The lines that hold one whole item of a `/\` list, but never its first. */
function* droppedConditions(text, hidden, { tokens, lists }) {
  const lines = linesOf(text, "tla");
  for (const { operator, items } of lists) {
    if (operator !== "/\\") continue;
    for (const { from, to } of items.slice(1)) {
      const { start, end, next } = lines[tokens[from].line];
      const startsLine = text.slice(start, tokens[from].start).trim() === "";
      const endsOnLine = tokens[to - 1].line === tokens[from].line && tokens[to]?.line !== tokens[from].line;
      const endsInComment = next > end && hidden[end];
      if (startsLine && endsOnLine && !endsInComment) yield { kind: "condition", start, original: text.slice(start, next), replacements: [""] };
    }
  }
}

const STANDARD_MODULES = new Set(["Naturals", "Integers", "Reals", "Sequences", "FiniteSets", "Bags", "TLC", "TLCExt"]);
const ALL_INHERITED = "vars";
const LOOSER_THAN_JUNCTIONS = new Set(["=>", "<=>", "\\equiv", "~>", "-+->"]);
const NOTHING = new Set();

function namesAfter(tokens, keywords) {
  const names = [];
  tokens.forEach(({ text }, at) => {
    if (!keywords.includes(text)) return;
    do names.push(tokens[++at]?.text);
    while (tokens[++at]?.text === ",");
  });
  return names;
}

/**
 * Tells which variables a step surely keeps, by the `UNCHANGED` on every way through it. What it cannot tell keeps nothing.
 * The variables of another module go by the name `vars`, as long as this text does not define that name.
 */
class KeptVariables {
  #tokens;
  #variables;
  #active = new Set();

  constructor({ tokens }) {
    this.#tokens = tokens;
    this.#variables = new Set(namesAfter(tokens, ["VARIABLE", "VARIABLES"]));
    const knowsAll = namesAfter(tokens, ["EXTENDS"]).every((name) => STANDARD_MODULES.has(name));
    if (this.#variables.size === 0 || !knowsAll) this.#variables.add(ALL_INHERITED);
  }

  areAllKeptBy(definition) {
    return this.#variables.isSubsetOf(this.#byDefinition(definition));
  }

  #byDefinition(definition) {
    return this.#once(definition, () => this.#byExpression(definition.from, definition.to, definition.scope));
  }

  #once(definition, read) {
    if (this.#active.has(definition)) return NOTHING;
    this.#active.add(definition);
    const kept = read();
    this.#active.delete(definition);
    return kept;
  }

  #definitionsNamed(name, scope) {
    for (let around = scope; around; around = around.outer) {
      const found = around.definitions.filter((definition) => definition.name === name);
      if (found.length > 0) return found;
    }
    return [];
  }

  #pastPart(at, to) {
    const { text, list, match } = this.#tokens[at];
    if (list) return list.items.at(-1).to;
    if (match > at) return match + 1;
    return TLA_BINDERS.has(text) || ["IF", "CASE", "LET"].includes(text) ? to : at + 1;
  }

  /** Splits the tokens at each one that `divides` takes and that no bracket, list or longer construct holds. */
  #split(from, to, divides) {
    const parts = [];
    let start = from;
    for (let at = from; at < to; at = this.#pastPart(at, to)) {
      if (!divides(this.#tokens[at])) continue;
      parts.push({ from: start, to: at, divider: this.#tokens[at].text });
      start = at + 1;
    }
    return [...parts, { from: start, to }];
  }

  #byExpression(from, to, scope) {
    const parts = this.#split(from, to, (token) => LOOSER_THAN_JUNCTIONS.has(token.text) || (isJunction(token) && !token.list));
    const dividers = new Set(parts.slice(0, -1).map(({ divider }) => divider));
    if (dividers.size === 0) return this.#byOperand(from, to, scope);
    const kept = () => parts.map((part) => this.#byOperand(part.from, part.to, scope));
    return dividers.size === 1 ? this.#joined([...dividers][0], kept) : NOTHING;
  }

  #joined(operator, kept) {
    if (operator === "/\\") return kept().reduce((left, right) => left.union(right));
    return operator === "\\/" ? kept().reduce((left, right) => left.intersection(right)) : NOTHING;
  }

  #byOperand(from, to, scope) {
    if (from >= to) return NOTHING;
    const token = this.#tokens[from];
    const { text, list } = token;
    if (text === "(" && token.match === to - 1) return this.#byExpression(from + 1, to - 1, scope);
    if (list) {
      if (list.items.at(-1).to !== to) return NOTHING;
      return this.#joined(list.operator, () => list.items.map((item) => this.#byExpression(item.from + 1, item.to, scope)));
    }
    if (text === "UNCHANGED") return this.#byUnchanged(from + 1, to, scope);
    if (text === "\\E" && token.colon) return this.#byExpression(token.colon + 1, to, scope);
    if (text === "LET" && token.in) return this.#byExpression(token.in + 1, to, token.scope);
    if (text === "IF" && token.else) {
      return this.#byExpression(token.then + 1, token.else, scope).intersection(this.#byExpression(token.else + 1, to, scope));
    }
    if (text === "CASE" && token.arms.length > 0) {
      return this.#joined("\\/", () => token.arms.map((arm) => this.#byExpression(arm.from, arm.to, scope)));
    }
    const next = this.#tokens[from + 1];
    const isWholeCall = from + 1 === to || (next.text === "(" && next.match === to - 1);
    const named = isTlaName(token) && isWholeCall ? this.#definitionsNamed(text, scope) : [];
    return named.length === 1 ? this.#byDefinition(named[0]) : NOTHING;
  }

  /** The variables of an unchanged value that is a variable, a tuple of them, or a name for such a tuple. */
  #byUnchanged(from, to, scope) {
    if (from >= to) return NOTHING;
    const token = this.#tokens[from];
    if (token.match === to - 1 && token.text === "(") return this.#byUnchanged(from + 1, to - 1, scope);
    if (token.match === to - 1 && token.text === "<<") {
      return this.#split(from + 1, to - 1, ({ text }) => text === ",")
        .map((part) => this.#byUnchanged(part.from, part.to, scope))
        .reduce((left, right) => left.union(right));
    }
    if (from + 1 !== to || !isTlaName(token)) return NOTHING;
    const named = this.#definitionsNamed(token.text, scope);
    if (named.length === 0) return this.#variables.has(token.text) ? new Set([token.text]) : NOTHING;
    if (named.length > 1 || named[0].hasParameters) return NOTHING;
    return this.#once(named[0], () => this.#byUnchanged(named[0].from, named[0].to, named[0].scope));
  }
}

/** The parts of the text that hold a definition whose whole effect is that every variable keeps its value. */
function idleParts(reader) {
  const kept = new KeptVariables(reader);
  return reader.scopes
    .flatMap(({ definitions }) => definitions)
    .filter((definition) => definition.to > definition.from && kept.areAllKeptBy(definition))
    .map(({ head, to }) => ({ start: reader.tokens[head].start, end: reader.tokens[to - 1].end }));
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
  const reader = new TlaReader(visibleTla(text, hidden));
  const firstBullets = new Set(reader.lists.map(({ items }) => reader.tokens[items[0].from].start));
  const idle = idleParts(reader);
  return [...sitesOf(text, "tla"), ...droppedConditions(text, hidden, reader)].filter(({ kind, start, original }) =>
    !(kind === "logical" && firstBullets.has(start)) && !idle.some((part) => start < part.end && part.start < start + original.length));
}

const isCode = (hidden, { kind, start, original }) =>
  kind === "condition" || (!hidden[start] && !hidden[start + original.length - 1]);

/**
 * Every change the rules make to `text`, in file order. `lines` (line numbers, from 1) keeps only the changes that start on
 * those lines, with the ids they have in the whole list. A line ends where the language ends it. `start` and `end` are offsets
 * into `text`; `before` and `after` are the changed line without its line break, and a dropped line has an empty `after`.
 */
export function mutationsOf(text, language, { lines } = {}) {
  if (!Object.hasOwn(RULES, language ?? "")) throw new Error(`no mutation rules for the language ${language}`);
  const hidden = hiddenParts(text, language);
  const sites = (language === "tla" ? tlaSites(text, hidden) : [...sitesOf(text, language)])
    .filter((site) => isCode(hidden, site))
    .sort((left, right) => left.start - right.start);
  const wanted = lines && new Set(lines);
  const textLines = linesOf(text, language);

  const changes = [];
  let line = 1;
  for (const { kind, start, original, replacements } of sites) {
    while (line < textLines.length && textLines[line].start <= start) line++;
    if (wanted && !wanted.has(line)) continue;
    const { start: lineStart, end: lineStop } = textLines[line - 1];
    const column = start - lineStart + 1;
    const end = start + original.length;
    const before = text.slice(lineStart, lineStop);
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
