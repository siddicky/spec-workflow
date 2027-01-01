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

const MASK_ONLY_LANGUAGES = { ".go": "go", ".rs": "rust" };

/** The language `maskNonCode` and `maskCommentsAndTypes` read the file at `file` in, or null when they cannot read it. */
export const maskLanguageOf = (file) => languageOf(file) ?? MASK_ONLY_LANGUAGES[path.extname(file)] ?? null;

const SCRIPT_LANGUAGES = new Set(["javascript", "typescript"]);

const COMMENT = 1;
const STRING = 2;
const ERASED = 3;
const ERASED_HEAD = 4;
const ERASED_TESTS = 5;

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

function nestedCommentEnd(text, open, opening, closing) {
  let depth = 1;
  let at = open + 2;
  while (at < text.length && depth > 0) {
    if (text.startsWith(opening, at)) {
      depth++;
      at += 2;
    } else if (text.startsWith(closing, at)) {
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

/** Where the template text that starts at `from` stops: at its closing backtick, at a `${`, or at the end. */
function templateTextStop(text, from) {
  let at = from;
  while (at < text.length && text[at] !== "`" && !text.startsWith("${", at)) at += text[at] === "\\" ? 2 : 1;
  return Math.min(at, text.length);
}

const TYPE_TOKEN = /\s+|\/\/.*|\/\*[^]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[^]|[^`\\])*`|=>|-?\d[\w.]*|[\w$\u0080-\uffff]+|\.{3}|[<>()[\]{},.@#]|[|&](?![|&=])|[:;?=+-](?![=+-])/y;
const TYPE_OPENING = { ">": "<", ")": "(", "]": "[", "}": "{" };
const TYPE_PREFIXES = new Set(["abstract", "asserts", "const", "import", "infer", "keyof", "new", "out", "readonly", "typeof", "unique"]);
const TYPE_INFIXES = new Set(["as", "extends", "in", "is"]);
const TYPE_PART_END = /(?:[\w$\u0080-\uffff)\]}"'`]|(?<!=)>)$/;
const TYPE_PART_START = /^(?:[\w$\u0080-\uffff({"'`]|-\d)/;

/**
 * Where the `>` stands that closes the list of types opened by the `<` at `open`, or -1 when no such list can stand there.
 * Only the parameters of a declaration have defaults; `hasDefaults` tells whether this list may hold some.
 */
function typeListEnd(text, open, { hasDefaults }) {
  const brackets = [];
  let before = "";
  let isConditional = false;
  let at = open;
  while (at < text.length) {
    const token = matchFrom(TYPE_TOKEN, text, at)?.[0];
    if (token === undefined) return -1;
    if (isSpace(token[0]) || token.startsWith("//") || token.startsWith("/*")) {
      at += token.length;
      continue;
    }
    const around = brackets.at(-1);
    const follows = TYPE_PART_END.test(before) && !TYPE_PREFIXES.has(before) && !TYPE_INFIXES.has(before);
    if (follows && around !== "{" && TYPE_PART_START.test(token) && !TYPE_INFIXES.has(token) && !(before === ">" && token === "(")) return -1;
    if (token === "extends") isConditional = true;
    if ("<([{".includes(token)) brackets.push(token);
    else if (Object.hasOwn(TYPE_OPENING, token)) {
      if (brackets.pop() !== TYPE_OPENING[token]) return -1;
      if (brackets.length === 0) return at;
    } else if (token === "=" && !hasDefaults && brackets.length === 1) return -1;
    else if (around === "<" && (";+-".includes(token) || ("?:".includes(token) && !isConditional))) return -1;
    before = token;
    at += token.length;
  }
  return -1;
}

/** What may stand at a place of a script. Only after a VALUE does a `/` divide and a `<` compare. */
const STATEMENT = "statement";
const MEMBER = "member";
const NAMED = "named member";
const OPERAND = "operand";
const ARROW_BODY = "arrow body";
const VALUE = "value";

const SCRIPT_WORD = `(?:${WORD_UNIT.source})`;
const SCRIPT_TOKEN = new RegExp(String.raw`\d${SCRIPT_WORD}*(?:\.(?!\.)${SCRIPT_WORD}*)?|#?${SCRIPT_WORD}+|@\s*${SCRIPT_WORD}+(?:\.${SCRIPT_WORD}+)*|\+\+|--|=>|[=!]==?|<<=?|<=|&&|\|\||\?\?|\?\.(?!\d)|\.{3}|[^]`, "y");
const BEFORE_AN_OPERAND = new Set(["return", "throw", "case", "typeof", "void", "delete", "new", "in", "instanceof", "extends", "const", "let", "var", "function"]);
const VARIABLE_KEYWORDS = new Set(["const", "let", "var"]);
const BEFORE_A_STATEMENT = new Set(["do", "else", "try", "finally", "debugger"]);
const HEADS = new Set(["if", "while", "for", "with", "switch", "catch"]);
const JUMPS = new Set(["break", "continue"]);
const ENDED_BY_A_LINE_BREAK = new Set(["return", "yield", ...JUMPS]);
const TYPE_WORDS_BEFORE_A_TYPE = new Set(["is", "keyof", "readonly"]);
const CONTINUES_A_MODULE_DECLARATION = new Set(["from", "as", "with", "assert"]);
const STARTS_A_LINE_AFTER_A_TYPE = new Set(["/", "*", "<", "(", "[", "`", "+", "-", "~"]);
const SCRIPT_OPENING = { ")": "(", "]": "[", "}": "{" };

const SAME_LINE_SPACE = String.raw`[^\S\n\r\u2028\u2029]`;
const SAME_LINE_NAME = String.raw`${SAME_LINE_SPACE}+(?!(?:in|instanceof|of|as|satisfies)\b)(?=${SCRIPT_WORD}|["'])`;
const beforeName = (words) => new RegExp(`(?:${words})${SAME_LINE_NAME}`, "y");
const DECLARATION_PREFIX = new RegExp(`(?:${beforeName("declare|abstract").source}|const(?=\\s+enum\\s))`, "y");
const BODY_DECLARATION = beforeName("interface|enum|namespace|module");
const GLOBAL_DECLARATION = /global(?=\s*\{)/y;
const TYPE_ALIAS = new RegExp(String.raw`type\s+${SCRIPT_WORD}+\s*[=<]`, "y");
const ONE_LINE_TYPE_ALIAS = new RegExp(String.raw`type${SAME_LINE_SPACE}+${SCRIPT_WORD}`, "y");
const EXPORT_LIST = /export\s*(?:type\s*)?[*{]/y;
const IMPORT_EXPRESSION = /import\s*[(.]/y;
const ASYNC_FUNCTION = new RegExp(String.raw`async${SAME_LINE_SPACE}+function(?![\w$])`, "y");
const ASYNC_ARROW = new RegExp(String.raw`async${SAME_LINE_SPACE}*(?:[(<]|${SCRIPT_WORD})`, "y");
const AWAIT_AS_NAME = /await\s*(?:[=;,)\]}.?:*%&|^>]|$|(?:in|instanceof|of)\b)/y;
const OPTIONAL_MARK = /\?\s*[:,)\]=]/y;
const AFTER_TYPE_ARGUMENTS = new RegExp(String.raw`${SAME_LINE_SPACE}*(?:[\n\r\u2028\u2029(\x60,;:)\]}|&?.*/%^]|!=|(?<!>)=|(?:as|satisfies|in|instanceof)\b|$)`, "y");

const JSX_OPEN = new RegExp(String.raw`<\s*(${SCRIPT_WORD}(?:${SCRIPT_WORD}|[.:-])*|(?=>))`, "y");
const JSX_CLOSE = new RegExp(String.raw`</\s*((?:${SCRIPT_WORD}|[.:-])*)\s*>`, "y");
const JSX_ATTRIBUTE_TEXT = new RegExp(String.raw`(?:${SCRIPT_WORD}|[\s.:=-]|//.*|/\*[^]*?\*/|"[^"]*"|'[^']*')+`, "y");
const TYPE_PARAMETER = /\s+extends\s+[^\s=>/]/y;

/**
 * Reads JavaScript or TypeScript once from the start and keeps on a stack what is open, so that at every place it knows
 * what may stand there. `spans` holds the parts that are no code,
 * and the heads and bodies of `type` and `interface` declarations, which are erased before the code runs.
 */
class ScriptReader {
  spans = [];
  #text;
  #hasTypes;
  #frames = [];
  #base = 0;
  #state = STATEMENT;
  #last = { text: "", end: 0 };
  #notJsx = new Set();
  #awaitIsName = false;

  constructor(text, { hasTypes }) {
    this.#text = text;
    this.#hasTypes = hasTypes;
    this.#open({ start: STATEMENT, scope: { isTop: true }, isErased: false });
    let at = text.startsWith("#!") ? this.#hide(0, scriptLineEnd(text, 0), COMMENT) : 0;
    while (at < text.length) at = this.#read(at);
  }

  get #frame() {
    return this.#frames.at(-1);
  }

  #is(pattern, at) {
    return matchFrom(pattern, this.#text, at) !== null;
  }

  #hide(start, end, part) {
    this.spans.push([start, end, part]);
    return end;
  }

  /** Allows no change on the rest of a line that cannot be told apart. */
  #doubt(at) {
    this.#hide(at, scriptLineEnd(this.#text, at), STRING);
  }

  /**
   * Opens a part that starts in the state `start` and leaves the state `after` behind it. `scope` is the function around it.
   * The `bodies` of a part are those its declarations announced and whose `{` has not come yet.
   */
  #open({ open = "", start = OPERAND, after = VALUE, scope = this.#frame.scope, isType = false, isErased = this.#isErased, ...rest }) {
    this.#frames.push({ open, start, after, scope, outerScope: scope, isType, inType: isType, isErased, conditionals: 0, bodies: [], ...rest });
    this.#state = start;
  }

  #close(open) {
    const depth = this.#frames.findLastIndex((frame) => frame.open === open);
    if (depth < Math.max(this.#base, 1)) return false;
    this.#state = this.#frames[depth].after;
    this.#frames.length = depth;
    return true;
  }

  /** Reads the code of a `{` that text surrounds. Returns just past its `}`, or -1 when it stays open. */
  #embeddedEnd(from, isType = false) {
    const base = this.#base;
    const depth = this.#frames.length;
    this.#base = depth;
    this.#open({ open: "{", isType });
    let at = from;
    while (at < this.#text.length && this.#frames.length > depth) at = this.#read(at);
    this.#base = base;
    return this.#frames.length > depth ? -1 : at;
  }

  #startNext() {
    const frame = this.#frame;
    Object.assign(frame, {
      scope: frame.outerScope, inType: frame.isType, conditionals: 0, bodies: [],
      isModuleDeclaration: false, isVariableList: false, isBare: false, isAlias: false, isCase: false,
      isErasedAlias: false, isErasedAliasBody: false,
      isAsserted: false, isReturnType: false, mayHaveReturnType: false, isAsync: false, isGenerator: false,
    });
    this.#state = frame.start;
  }

  get #isInType() {
    return this.#frame.inType || this.#frame.isAsserted === true;
  }

  get #isErased() {
    return this.#frame.isErased || this.#frame.isErasedAliasBody === true;
  }

  get #holdsStatements() {
    return this.#frame.start === STATEMENT || this.#frame.start === MEMBER;
  }

  /** Whether a line break before the next token ended the statement or member, given that the token may start one. */
  #endsAtLineBreak(onNewLine) {
    if (!onNewLine || !this.#holdsStatements) return false;
    return this.#state === VALUE || (this.#last.isKeyword && ENDED_BY_A_LINE_BREAK.has(this.#last.text));
  }

  /** What is no expression ends at a line break even before a token that would go on with one: a type, an import, `let a`. */
  #endsDeclaration(text, onNewLine) {
    const { inType, isModuleDeclaration, isBare } = this.#frame;
    return this.#endsAtLineBreak(onNewLine) && (inType || isModuleDeclaration || isBare) && STARTS_A_LINE_AFTER_A_TYPE.has(text);
  }

  #read(at) {
    const end = this.#readToken(at);
    return this.#isErased ? this.#hide(at, end, ERASED) : end;
  }

  #readToken(at) {
    const text = this.#text;
    const char = text[at];
    if (text.startsWith("//", at)) return this.#hide(at, scriptLineEnd(text, at), COMMENT);
    if (text.startsWith("/*", at)) return this.#hide(at, pastOrEnd(text, "*/", at + 2), COMMENT);
    if (isSpace(char)) return at + 1;

    const onNewLine = SCRIPT_LINE_BREAK.test(text.slice(this.#last.end, at));
    const isStart = this.#state === this.#frame.start && this.#holdsStatements && !this.#last.isPrefix;
    if ((isStart && char !== ":" && char !== ",") || this.#endsDeclaration(char, onNewLine)) this.#startNext();

    if (char === "'" || char === '"') {
      return this.#readLiteral(at, this.#hide(at, stringEnd(text, at, { overLines: false }), STRING), onNewLine);
    }
    if (char === "`") return this.#readLiteral(at, this.#templateEnd(at), false);
    if (char === "/") return this.#readSlash(at);
    if (at === this.#frame.closeAt) {
      this.#hide(at, at + 1, STRING);
      this.#close("<");
      return this.#remember(at, at + 1);
    }
    if (char === "<" && !this.#is(/<[<=]/y, at)) return this.#readAngle(at);

    const token = matchFrom(SCRIPT_TOKEN, text, at)[0];
    const end = at + token.length;
    if (isWordUnit(char) || (char === "#" && token.length > 1)) this.#readWord(token, at, onNewLine);
    else {
      this.#readPunctuator(token, at, onNewLine);
      this.#remember(at, end, { isPrefix: char === "@" });
    }
    return end;
  }

  #remember(start, end, notes) {
    this.#last = { text: this.#text.slice(start, end), end, ...notes };
    return end;
  }

  #readLiteral(start, end, onNewLine) {
    if (this.#endsAtLineBreak(onNewLine)) this.#startNext();
    this.#state = this.#nameOr(VALUE);
    return this.#remember(start, end);
  }

  #nameOr(state) {
    return this.#state === MEMBER || this.#state === NAMED ? NAMED : state;
  }

  #templateEnd(open) {
    const text = this.#text;
    let from = open;
    let stop = templateTextStop(text, open + 1);
    while (text[stop] === "$") {
      this.#hide(from, stop + 2, STRING);
      const end = this.#embeddedEnd(stop + 2, this.#frame.inType);
      if (end < 0) return text.length;
      from = end - 1;
      stop = templateTextStop(text, end);
    }
    return this.#hide(from, Math.min(text.length, stop + 1), STRING);
  }

  #readSlash(at) {
    if (this.#state !== VALUE) {
      const end = this.#state === MEMBER || this.#state === NAMED ? -1 : regexEnd(this.#text, at);
      if (end >= 0) return this.#readLiteral(at, this.#hide(at, end, ERASED), false);
      this.#doubt(at);
    }
    this.#state = OPERAND;
    return this.#remember(at, at + 1);
  }

  #readAngle(at) {
    const frame = this.#frame;
    const isMember = this.#state === MEMBER || this.#state === NAMED;
    const isAfterValue = this.#state === VALUE;
    if (!isAfterValue && !isMember && !frame.inType) {
      const end = this.#elementOrBack(at);
      if (end >= 0) {
        this.#state = VALUE;
        return this.#remember(at, end);
      }
    }
    const isAsyncArrow = this.#last.isKeyword && this.#last.text === "async";
    const isDeclared = !isAfterValue || frame.inType || frame.bodies.length > 0 || isAsyncArrow;
    const close = this.#hasTypes ? typeListEnd(this.#text, at, { hasDefaults: isDeclared }) : -1;
    const isList = close >= 0 && (isDeclared || frame.isAsserted || this.#is(AFTER_TYPE_ARGUMENTS, close + 1));
    if (isList) {
      this.#hide(at, at + 1, STRING);
      this.#open({ open: "<", after: this.#state === MEMBER ? NAMED : this.#state, isType: true, closeAt: close });
    } else {
      if (!isAfterValue) this.#doubt(at);
      this.#state = OPERAND;
    }
    return this.#remember(at, at + 1);
  }

  /** Just past the JSX element at `at`, or -1 with everything as it was when none closes. */
  #elementOrBack(at) {
    if (this.#notJsx.has(at)) return -1;
    const before = { spans: this.spans.length, frames: this.#frames.length, base: this.#base, state: this.#state, last: this.#last };
    const end = this.#elementEnd(at);
    if (end >= 0) return end;
    this.#notJsx.add(at);
    this.spans.length = before.spans;
    this.#frames.length = before.frames;
    this.#base = before.base;
    this.#state = before.state;
    this.#last = before.last;
    return -1;
  }

  #elementEnd(open) {
    const text = this.#text;
    const tag = matchFrom(JSX_OPEN, text, open);
    if (!tag) return -1;
    const name = tag[1];
    let at = open + tag[0].length;
    if (this.#is(TYPE_PARAMETER, at)) return -1;
    if (this.#hasTypes && text[at] === "<") at = typeListEnd(text, at, { hasDefaults: false }) + 1;
    if (at === 0) return -1;

    let from = open;
    let inTag = true;
    while (at < text.length) {
      const char = text[at];
      if (char === "{") {
        this.#hide(from, at + 1, STRING);
        at = this.#embeddedEnd(at + 1);
        from = at - 1;
      } else if (inTag && text.startsWith("/>", at)) return this.#hide(from, at + 2, STRING);
      else if (inTag && char === ">") {
        if (!text.includes("</", at)) return -1;
        inTag = false;
        at++;
      } else if (!inTag && text.startsWith("</", at)) {
        const close = matchFrom(JSX_CLOSE, text, at);
        return close?.[1] === name ? this.#hide(from, at + close[0].length, STRING) : -1;
      } else if (char === "<") {
        this.#hide(from, at, STRING);
        at = this.#elementEnd(at);
        from = at;
      } else if (inTag) {
        const attributes = matchFrom(JSX_ATTRIBUTE_TEXT, text, at);
        at = attributes ? at + attributes[0].length : -1;
      } else at++;
      if (at < 0) return -1;
    }
    return -1;
  }

  #readWord(word, at, onNewLine) {
    const last = this.#last;
    const end = at + word.length;
    if (last.text === "." || last.text === "?.") {
      this.#state = VALUE;
      return this.#remember(at, end);
    }
    if (this.#goesOn(word, onNewLine)) return this.#remember(at, end);
    if (this.#endsAtLineBreak(onNewLine) && !(last.isKeyword && last.text === "class")) this.#startNext();

    const frame = this.#frame;
    if (this.#state === MEMBER || this.#state === NAMED) {
      if (word === "async") frame.isAsync = true;
      this.#state = NAMED;
      return this.#remember(at, end);
    }
    if (last.isKeyword && JUMPS.has(last.text) && !onNewLine) {
      this.#state = frame.start;
      return this.#remember(at, end);
    }
    if (last.isKeyword && last.text === "for" && word === "await") return this.#remember(at, end, { isKeyword: true, head: "for" });
    if (this.#state === STATEMENT && this.#readDeclaration(word, at)) return undefined;
    return this.#readExpressionWord(word, at);
  }

  /** Reads a word that goes on with the value before it. */
  #goesOn(word, onNewLine) {
    if (this.#state !== VALUE) return false;
    const { isModuleDeclaration, inType, bodies, head } = this.#frame;
    const isOperator = word === "in" || word === "instanceof" || word === "extends"
      || (word === "implements" && bodies.length > 0)
      || ((word === "as" || word === "satisfies") && !onNewLine)
      || (word === "of" && head === "for")
      || (inType && !onNewLine && TYPE_WORDS_BEFORE_A_TYPE.has(word));
    if (!isOperator && !(isModuleDeclaration && CONTINUES_A_MODULE_DECLARATION.has(word))) return false;
    this.#frame.isAsserted = word === "as" || word === "satisfies";
    this.#state = OPERAND;
    return true;
  }

  /** Reads a word that starts a declaration, or that stands before one. */
  #readDeclaration(word, at) {
    const frame = this.#frame;
    const end = at + word.length;
    if (word === "export" ? this.#is(EXPORT_LIST, at) : word === "import" && !this.#is(IMPORT_EXPRESSION, at)) {
      frame.isModuleDeclaration = true;
      this.#state = OPERAND;
    } else if (word === "export" || (word === "default" && this.#last.text === "export") || this.#is(DECLARATION_PREFIX, at)) {
      this.#remember(at, end, { isPrefix: true });
      return true;
    } else if (this.#is(TYPE_ALIAS, at)) {
      frame.isAlias = true;
      frame.isErasedAlias = this.#hasTypes && this.#is(ONE_LINE_TYPE_ALIAS, at);
      frame.aliasAt = at;
      frame.inType = true;
      this.#state = OPERAND;
    } else if (this.#is(BODY_DECLARATION, at)) {
      const start = word === "interface" || word === "enum" ? MEMBER : STATEMENT;
      const isType = word === "interface";
      frame.bodies.push({ start, after: frame.start, isType, isErased: this.#isErased || (isType && this.#hasTypes), declaredAt: at });
      this.#state = OPERAND;
    } else if (this.#is(GLOBAL_DECLARATION, at)) {
      frame.bodies.push({ start: STATEMENT, after: frame.start });
      this.#state = VALUE;
    } else return false;
    this.#remember(at, end);
    return true;
  }

  #readExpressionWord(word, at) {
    const frame = this.#frame;
    const end = at + word.length;
    const startsStatement = this.#state === STATEMENT;
    const after = startsStatement ? frame.start : VALUE;
    let isKeyword = true;
    if (word === "async" && (this.#is(ASYNC_FUNCTION, at) || this.#is(ASYNC_ARROW, at))) {
      frame.isAsync = true;
      if (this.#is(ASYNC_FUNCTION, at)) return this.#remember(at, end, { isPrefix: true });
      this.#state = VALUE;
    } else if (word === "class") {
      frame.bodies.push({ start: MEMBER, after, isClass: true });
      this.#state = VALUE;
    } else if (HEADS.has(word)) {
      this.#state = STATEMENT;
      return this.#remember(at, end, { isKeyword, head: word });
    } else if (BEFORE_A_STATEMENT.has(word)) this.#state = STATEMENT;
    else if ((word === "void" && frame.inType) || (word === "const" && this.#last.text === "as")) this.#state = VALUE;
    else if (BEFORE_AN_OPERAND.has(word) || JUMPS.has(word) || (word === "yield" && frame.scope.isGenerator) || this.#isAwait(word, at)) {
      if (word === "case") frame.isCase = true;
      if (VARIABLE_KEYWORDS.has(word)) frame.isVariableList = frame.isBare = true;
      if (word === "function") {
        frame.bodies.push({ start: STATEMENT, after, scope: { isAsync: frame.isAsync } });
        frame.isAsync = false;
      }
      this.#state = OPERAND;
    } else {
      isKeyword = false;
      this.#state = VALUE;
    }
    return this.#remember(at, end, { isKeyword, startsStatement });
  }

  /** `await` waits in an async function and at the top of a module, unless the text names something so there. */
  #isAwait(word, at) {
    const { scope } = this.#frame;
    if (word !== "await" || scope.isAsync) return word === "await";
    if (scope.isTop && this.#is(AWAIT_AS_NAME, at)) this.#awaitIsName = true;
    return scope.isTop === true && !this.#awaitIsName;
  }

  #readPunctuator(token, at, onNewLine) {
    const frame = this.#frame;
    const isMember = this.#state === MEMBER || this.#state === NAMED;
    if (token === "{") this.#openBrace(onNewLine);
    else if (token === "(") this.#openParenthesis(isMember);
    else if (token === "[") this.#open({ open: token, after: this.#nameOr(VALUE), isType: this.#isInType });
    else if (Object.hasOwn(SCRIPT_OPENING, token)) {
      if (!this.#close(SCRIPT_OPENING[token])) this.#doubt(at);
    } else if (token === ";") this.#endPart(frame.start);
    else if (token === ",") this.#endPart(frame.start === MEMBER ? MEMBER : OPERAND);
    else if (token === ":") this.#readColon(isMember);
    else if (token === "=>") this.#readArrow();
    else if (token === "?") {
      if (isMember || this.#is(OPTIONAL_MARK, at)) return;
      frame.conditionals++;
      frame.isAsserted = false;
      this.#state = OPERAND;
    } else if (token === "++" || token === "--" || token === "!") {
      if (isMember) return;
      if (this.#endsAtLineBreak(onNewLine)) this.#startNext();
      if (this.#state !== VALUE) this.#state = OPERAND;
    } else if (token[0] === "@") {
      if (this.#endsAtLineBreak(onNewLine)) this.#startNext();
    } else if (token === "*" && (isMember || (this.#last.isKeyword && this.#last.text === "function"))) {
      if (isMember) this.#state = NAMED;
      if (isMember) frame.isGenerator = true;
      else frame.bodies.at(-1).scope.isGenerator = true;
    } else if (isMember && (token === "+" || token === "-")) this.#state = NAMED;
    else {
      if (!"&|.".includes(token)) frame.isAsserted = false;
      if (token === "=") {
        frame.inType = frame.isType || frame.isAlias === true;
        frame.isBare = false;
        if (frame.isErasedAlias) this.#hide(frame.aliasAt, at, ERASED_HEAD);
        frame.isErasedAliasBody = frame.isErasedAlias;
      }
      this.#state = OPERAND;
    }
  }

  #endPart(state) {
    const { isModuleDeclaration, isVariableList, bodies } = this.#frame;
    this.#startNext();
    if (state === OPERAND) Object.assign(this.#frame, { isModuleDeclaration, isVariableList, isBare: isVariableList, bodies });
    this.#state = state;
  }

  #openBrace(onNewLine) {
    const frame = this.#frame;
    const block = { open: "{", start: STATEMENT, after: frame.start };
    const isDefaultExport = this.#last.isPrefix && this.#last.text === "default";
    if (this.#state === ARROW_BODY) {
      const { scope } = frame;
      frame.scope = frame.outerScope;
      this.#open({ ...block, scope });
    } else if (this.#endsAtLineBreak(onNewLine) && frame.bodies.length === 0) {
      this.#startNext();
      this.#open(block);
    } else if (this.#state === VALUE && frame.bodies.length > 0) {
      frame.inType = frame.isType;
      const body = frame.bodies.pop();
      if (body.isErased) this.#hide(body.declaredAt, this.#last.end, ERASED_HEAD);
      this.#open({ open: "{", ...body });
    } else if (this.#state === STATEMENT && !isDefaultExport) this.#open(block);
    else if (this.#state === NAMED) this.#open({ ...block, scope: {} });
    else this.#open({ open: "{", start: MEMBER, isType: this.#isInType });
  }

  #openParenthesis(isMember) {
    const frame = this.#frame;
    const { head, isPrefix, text } = this.#last;
    if (isPrefix && text[0] === "@") this.#open({ open: "(", after: this.#state });
    else if (head) this.#open({ open: "(", after: STATEMENT, head });
    else {
      if (isMember) {
        const scope = { isAsync: frame.isAsync && text !== "async", isGenerator: frame.isGenerator };
        frame.bodies.push({ start: STATEMENT, after: MEMBER, scope });
      }
      this.#open({ open: "(", isType: this.#isInType });
    }
  }

  /** In `a ? (b): C => d : e` the first `:` starts a return type, which only the second one shows. */
  #readColon(isMember) {
    const frame = this.#frame;
    const mayStartReturnType = frame.conditionals > 0 && this.#last.text === ")";
    if (frame.conditionals > 0) frame.conditionals--;
    else if (frame.mayHaveReturnType) frame.mayHaveReturnType = false;
    else if (frame.start === STATEMENT && (frame.isCase || this.#last.startsStatement)) {
      this.#startNext();
      return;
    } else if (!isMember || frame.isClass) {
      frame.inType = true;
      frame.isReturnType = this.#last.text === ")";
    }
    if (mayStartReturnType) frame.mayHaveReturnType = true;
    this.#state = OPERAND;
  }

  #readArrow() {
    const frame = this.#frame;
    if (frame.inType && (!frame.isReturnType || frame.bodies.length > 0 || frame.isType)) {
      this.#state = OPERAND;
      return;
    }
    frame.inType = false;
    frame.scope = { isAsync: frame.isAsync };
    frame.isAsync = false;
    this.#state = ARROW_BODY;
  }
}

function hideInScript(text, hide, language) {
  for (const span of new ScriptReader(text, { hasTypes: language === "typescript" }).spans) hide(...span);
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
    else if (text.startsWith("(*", at)) at = hide(at, nestedCommentEnd(text, at, "(*", "*)"), COMMENT);
    else if (text[at] === '"') at = hide(at, stringEnd(text, at, { overLines: false }), STRING);
    else at++;
  }
}

function hideInGo(text, hide) {
  let at = 0;
  while (at < text.length) {
    const char = text[at];
    if (text.startsWith("//", at)) at = hide(at, lineEnd(text, at), COMMENT);
    else if (text.startsWith("/*", at)) at = hide(at, pastOrEnd(text, "*/", at + 2), COMMENT);
    else if (char === "`") at = hide(at, pastOrEnd(text, "`", at + 1), STRING);
    else if (char === '"' || char === "'") at = hide(at, stringEnd(text, at, { overLines: false }), STRING);
    else at++;
  }
}

const RUST_RAW_STRING_OPEN = /(?<!\w)[bc]?r(#*)"/y;
const RUST_CHAR = /'(?:\\(?:u\{[^}']*\}|x[\da-fA-F]{2}|.)|[^\\'\n\r])'/uy;
const RUST_TEST_MODULE_OPEN = /#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\](?:\s|#\[[^\]]*\])*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{/y;

function rustHiddenAt(text, at) {
  const char = text[at];
  if (text.startsWith("//", at)) return { end: lineEnd(text, at), part: COMMENT };
  if (text.startsWith("/*", at)) return { end: nestedCommentEnd(text, at, "/*", "*/"), part: COMMENT };
  if (char === '"') return { end: stringEnd(text, at, { overLines: true }), part: STRING };
  const raw = matchFrom(RUST_RAW_STRING_OPEN, text, at);
  if (raw) return { end: pastOrEnd(text, `"${raw[1]}`, at + raw[0].length), part: STRING };
  const literal = matchFrom(RUST_CHAR, text, at);
  return literal && { end: at + literal[0].length, part: STRING };
}

function hideInRust(text, hide) {
  let testsFrom = -1;
  let depth = 0;
  let at = 0;
  while (at < text.length) {
    const hidden = rustHiddenAt(text, at);
    const opening = !hidden && testsFrom < 0 && matchFrom(RUST_TEST_MODULE_OPEN, text, at);
    if (hidden) at = hide(at, hidden.end, hidden.part);
    else if (opening) {
      testsFrom = at;
      depth = 1;
      at += opening[0].length;
    } else {
      if (text[at] === "{") depth++;
      else if (text[at] === "}") depth--;
      at++;
      if (testsFrom >= 0 && depth === 0) {
        hide(testsFrom, at, ERASED_TESTS);
        testsFrom = -1;
      }
    }
  }
  if (testsFrom >= 0) hide(testsFrom, text.length, ERASED_TESTS);
}

const READERS = {
  javascript: hideInScript, typescript: hideInScript, python: hideInPython, php: hideInPhp, tla: hideInTla, go: hideInGo, rust: hideInRust,
};

/**
 * For each character of `text`: 0 for code, or COMMENT, STRING or ERASED (a regular expression, a type body).
 * With `hidesHeads` also ERASED_HEAD, for what stands before the body of a `type` or `interface` declaration, and without
 * `keepsTests` also ERASED_TESTS, for a test module.
 */
function hiddenParts(text, language, { hidesHeads = false, keepsTests = false } = {}) {
  const hidden = new Uint8Array(text.length);
  READERS[language](text, (start, end, part) => {
    const isKept = (part === ERASED_HEAD && !hidesHeads) || (part === ERASED_TESTS && keepsTests);
    if (!isKept) hidden.fill(part, start, end);
    return end;
  }, language);
  return hidden;
}

/** The languages whose declarations are found by a pattern that allows only white space between the words. */
const DECLARED_BY_PATTERN = new Set(["typescript", "rust"]);

function maskedParts(text, language, keepsTests) {
  const options = { hidesHeads: true, keepsTests };
  const hidden = hiddenParts(text, language, options);
  if (!DECLARED_BY_PATTERN.has(language)) return hidden;
  const withoutComments = text.replace(/[^\n\r\u2028\u2029]/g, (char, at) => (hidden[at] === COMMENT ? " " : char));
  return hiddenParts(withoutComments, language, options).map((part, at) => (hidden[at] === COMMENT ? COMMENT : part));
}

function blank(text, language, { keepsTests = false }, isBlank) {
  const hidden = maskedParts(text, language, keepsTests);
  return text.replace(/[^\n\r\u2028\u2029]/gu, (char, at) => (isBlank(hidden[at]) ? " ".repeat(Buffer.byteLength(char)) : char));
}

/**
 * `text` with spaces for its comments, strings, regular expressions, TypeScript `type` and `interface` declarations and
 * Rust `#[cfg(test)]` modules: one for each UTF-8 byte of a character. Line breaks stay, so every byte offset into the
 * result is a byte offset into `text`.
 * @param {string} text
 * @param {string} language one that `maskLanguageOf` gives
 * @param {{keepsTests?: boolean}} [options] `keepsTests` reads Rust `#[cfg(test)]` modules as any other code
 */
export const maskNonCode = (text, language, options = {}) => blank(text, language, options, (part) => part !== 0);

/** As `maskNonCode`, but the strings stay, so that the module names in import statements can be read. */
export const maskCommentsAndTypes = (text, language, options = {}) => blank(text, language, options, (part) => part !== 0 && part !== STRING);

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
