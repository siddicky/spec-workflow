declare const BinAritOperator: {
  readonly Add: 81;
  readonly AddAssgn: 49;
  readonly And: 10;
  readonly AndArit: 11;
  readonly AndAssgn: 54;
  readonly AndBoolAssgn: 59;
  readonly Assgn: 87;
  readonly Comma: 98;
  readonly Eql: 45;
  readonly Geq: 48;
  readonly Gtr: 63;
  readonly Leq: 47;
  readonly Lss: 65;
  readonly Mul: 43;
  readonly MulAssgn: 51;
  readonly Neq: 46;
  readonly Or: 13;
  readonly OrArit: 12;
  readonly OrAssgn: 55;
  readonly OrBoolAssgn: 60;
  readonly Pow: 44;
  readonly PowAssgn: 62;
  readonly Quo: 101;
  readonly QuoAssgn: 52;
  readonly Rem: 89;
  readonly RemAssgn: 53;
  readonly Shl: 71;
  readonly ShlAssgn: 57;
  readonly Shr: 64;
  readonly ShrAssgn: 58;
  readonly Sub: 83;
  readonly SubAssgn: 50;
  readonly TernColon: 104;
  readonly TernQuest: 85;
  readonly Xor: 96;
  readonly XorAssgn: 56;
  readonly XorBool: 97;
  readonly XorBoolAssgn: 61;
};
type BinAritOperator = ValueOf<typeof BinAritOperator>;
declare const BinCmdOperator: {
  readonly AndStmt: 11;
  readonly OrStmt: 12;
  readonly Pipe: 13;
  readonly PipeAll: 14;
};
type BinCmdOperator = ValueOf<typeof BinCmdOperator>;
declare const BinTestOperator: {
  readonly AndTest: 11;
  readonly OrTest: 12;
  readonly TsAfter: 63;
  readonly TsBefore: 65;
  readonly TsDevIno: 132;
  readonly TsEql: 133;
  readonly TsGeq: 136;
  readonly TsGtr: 138;
  readonly TsLeq: 135;
  readonly TsLss: 137;
  readonly TsMatch: 45;
  readonly TsMatchShort: 87;
  readonly TsNeq: 134;
  readonly TsNewer: 130;
  readonly TsNoMatch: 46;
  readonly TsOlder: 131;
  readonly TsReMatch: 129;
};
type BinTestOperator = ValueOf<typeof BinTestOperator>;
declare const CaseOperator: {
  readonly Break: 35;
  readonly Fallthrough: 36;
  readonly Resume: 37;
  readonly ResumeKorn: 38;
};
type CaseOperator = ValueOf<typeof CaseOperator>;
declare const GlobOperator: {
  readonly GlobExcept: 143;
  readonly GlobOne: 142;
  readonly GlobOneOrMore: 141;
  readonly GlobZeroOrMore: 140;
  readonly GlobZeroOrOne: 139;
};
type GlobOperator = ValueOf<typeof GlobOperator>;
declare const ParExpOperator: {
  readonly AlternateUnset: 81;
  readonly AlternateUnsetOrNull: 82;
  readonly ArrayExclude: 94;
  readonly ArrayIntersect: 95;
  readonly AssignUnset: 87;
  readonly AssignUnsetOrNull: 88;
  readonly DefaultUnset: 83;
  readonly DefaultUnsetOrNull: 84;
  readonly ErrorUnset: 85;
  readonly ErrorUnsetOrNull: 86;
  readonly LowerAll: 99;
  readonly LowerFirst: 98;
  readonly MatchEmpty: 93;
  readonly OtherParamOps: 100;
  readonly RemLargePrefix: 92;
  readonly RemLargeSuffix: 90;
  readonly RemSmallPrefix: 91;
  readonly RemSmallSuffix: 89;
  readonly UpperAll: 97;
  readonly UpperFirst: 96;
};
type ParExpOperator = ValueOf<typeof ParExpOperator>;
declare const ParNamesOperator: {
  readonly NamesPrefix: 43;
  readonly NamesPrefixWords: 100;
  readonly None: 0;
};
type ParNamesOperator = ValueOf<typeof ParNamesOperator>;
declare const ProcOperator: {
  readonly CmdIn: 78;
  readonly CmdInTemp: 79;
  readonly CmdOut: 80;
};
type ProcOperator = ValueOf<typeof ProcOperator>;
declare const RedirOperator: {
  readonly AppAll: 76;
  readonly AppAllClob: 77;
  readonly AppClob: 70;
  readonly AppOut: 64;
  readonly ClbOut: 69;
  readonly DashHdoc: 72;
  readonly DplIn: 67;
  readonly DplOut: 68;
  readonly Hdoc: 71;
  readonly RdrAll: 74;
  readonly RdrAllClob: 75;
  readonly RdrClob: 69;
  readonly RdrIn: 65;
  readonly RdrInOut: 66;
  readonly RdrOut: 63;
  readonly WordHdoc: 73;
};
type RedirOperator = ValueOf<typeof RedirOperator>;
declare const UnAritOperator: {
  readonly BitNegation: 40;
  readonly Dec: 42;
  readonly Inc: 41;
  readonly Minus: 83;
  readonly Not: 39;
  readonly Plus: 81;
};
type UnAritOperator = ValueOf<typeof UnAritOperator>;
declare const UnTestOperator: {
  readonly TsBlckSp: 109;
  readonly TsCharSp: 108;
  readonly TsDirect: 107;
  readonly TsEmpStr: 124;
  readonly TsExec: 121;
  readonly TsExists: 105;
  readonly TsFdTerm: 123;
  readonly TsGIDSet: 114;
  readonly TsGrpOwn: 116;
  readonly TsModif: 118;
  readonly TsNempStr: 125;
  readonly TsNmPipe: 110;
  readonly TsNoEmpty: 122;
  readonly TsNot: 39;
  readonly TsOptSet: 126;
  readonly TsParen: 27;
  readonly TsRead: 119;
  readonly TsRefVar: 128;
  readonly TsRegFile: 106;
  readonly TsSmbLink: 112;
  readonly TsSocket: 111;
  readonly TsSticky: 113;
  readonly TsUIDSet: 115;
  readonly TsUsrOwn: 117;
  readonly TsVarSet: 127;
  readonly TsWrite: 120;
};
type UnTestOperator = ValueOf<typeof UnTestOperator>;
interface BaseNode {
  type: string;
  start: number;
  end: number;
}
interface File extends BaseNode {
  type: 'File';
  name: string;
  stmts: Stmt[];
  lastComments: Comment[];
}
interface Comment extends BaseNode {
  type: 'Comment';
  hash: Pos;
  text: string;
}
interface Stmt extends BaseNode {
  type: 'Stmt';
  comments: Comment[];
  cmd: Command | null;
  position: Pos;
  semicolon: Pos;
  negated: boolean;
  background: boolean;
  coprocess: boolean;
  disown: boolean;
  redirs: Redirect[];
}
interface Assign extends BaseNode {
  type: 'Assign';
  append: boolean;
  naked: boolean;
  name: Lit | null;
  index: ArithmExpr | null;
  value: Word | null;
  array: ArrayExpr | null;
}
interface Redirect extends BaseNode {
  type: 'Redirect';
  opPos: Pos;
  closePos: Pos;
  op: RedirOperator;
  n: Lit | null;
  word: Word | null;
  hdoc: Word | null;
}
interface CallExpr extends BaseNode {
  type: 'CallExpr';
  assigns: Assign[];
  args: Word[];
}
interface Subshell extends BaseNode {
  type: 'Subshell';
  lparen: Pos;
  rparen: Pos;
  stmts: Stmt[];
  lastComments: Comment[];
}
interface Block extends BaseNode {
  type: 'Block';
  lbrace: Pos;
  rbrace: Pos;
  stmts: Stmt[];
  lastComments: Comment[];
}
interface TryClause extends BaseNode {
  type: 'TryClause';
  try: Block | null;
  alwaysPos: Pos;
  always: Block | null;
}
interface IfClause extends BaseNode {
  type: 'IfClause';
  position: Pos;
  thenPos: Pos;
  fiPos: Pos;
  cond: Stmt[];
  condComments: Comment[];
  then: Stmt[];
  thenComments: Comment[];
  else: IfClause | null;
  lastComments: Comment[];
}
interface WhileClause extends BaseNode {
  type: 'WhileClause';
  whilePos: Pos;
  doPos: Pos;
  donePos: Pos;
  until: boolean;
  cond: Stmt[];
  condComments: Comment[];
  do: Stmt[];
  doComments: Comment[];
}
interface ForClause extends BaseNode {
  type: 'ForClause';
  forPos: Pos;
  doPos: Pos;
  donePos: Pos;
  select: boolean;
  braces: boolean;
  loop: Loop | null;
  do: Stmt[];
  doComments: Comment[];
}
interface RepeatClause extends BaseNode {
  type: 'RepeatClause';
  repeatPos: Pos;
  doPos: Pos;
  donePos: Pos;
  braces: boolean;
  count: Word | null;
  do: Stmt[];
  doComments: Comment[];
}
interface WordIter extends BaseNode {
  type: 'WordIter';
  name: Lit | null;
  names: Lit[];
  inPos: Pos;
  items: Word[];
}
interface CStyleLoop extends BaseNode {
  type: 'CStyleLoop';
  lparen: Pos;
  rparen: Pos;
  init: ArithmExpr | null;
  cond: ArithmExpr | null;
  post: ArithmExpr | null;
}
interface BinaryCmd extends BaseNode {
  type: 'BinaryCmd';
  opPos: Pos;
  op: BinCmdOperator;
  x: Stmt | null;
  y: Stmt | null;
}
interface FuncDecl extends BaseNode {
  type: 'FuncDecl';
  position: Pos;
  rsrvWord: boolean;
  parens: boolean;
  name: Lit | null;
  names: Lit[];
  body: Stmt | null;
  args: Word[];
}
interface Word extends BaseNode {
  type: 'Word';
  parts: WordPart[];
}
interface Lit extends BaseNode {
  type: 'Lit';
  valuePos: Pos;
  valueEnd: Pos;
  value: string;
}
interface SglQuoted extends BaseNode {
  type: 'SglQuoted';
  left: Pos;
  right: Pos;
  dollar: boolean;
  value: string;
}
interface DblQuoted extends BaseNode {
  type: 'DblQuoted';
  left: Pos;
  right: Pos;
  dollar: boolean;
  parts: WordPart[];
}
interface CmdSubst extends BaseNode {
  type: 'CmdSubst';
  left: Pos;
  right: Pos;
  stmts: Stmt[];
  lastComments: Comment[];
  backquotes: boolean;
  tempFile: boolean;
  replyVar: boolean;
}
interface ParamExp extends BaseNode {
  type: 'ParamExp';
  dollar: Pos;
  rbrace: Pos;
  short: boolean;
  flags: Lit | null;
  excl: boolean;
  length: boolean;
  width: boolean;
  isSet: boolean;
  split: number;
  globSubst: number;
  rcExpand: number;
  param: Lit | null;
  nestedParam: WordPart | null;
  index: ArithmExpr | null;
  subscripts: ArithmExpr[];
  modifiers: Lit[];
  slice: Slice | null;
  repl: Replace | null;
  names: ParNamesOperator;
  exp: Expansion | null;
}
interface Slice {
  offset: ArithmExpr | null;
  length: ArithmExpr | null;
}
interface Replace {
  all: boolean;
  orig: Word | null;
  with: Word | null;
}
interface Expansion {
  op: ParExpOperator;
  word: Word | null;
}
interface ArithmExp extends BaseNode {
  type: 'ArithmExp';
  left: Pos;
  right: Pos;
  bracket: boolean;
  unsigned: boolean;
  x: ArithmExpr | null;
}
interface ArithmCmd extends BaseNode {
  type: 'ArithmCmd';
  left: Pos;
  right: Pos;
  unsigned: boolean;
  x: ArithmExpr | null;
}
interface BinaryArithm extends BaseNode {
  type: 'BinaryArithm';
  opPos: Pos;
  op: BinAritOperator;
  x: ArithmExpr | null;
  y: ArithmExpr | null;
}
interface UnaryArithm extends BaseNode {
  type: 'UnaryArithm';
  opPos: Pos;
  op: UnAritOperator;
  post: boolean;
  x: ArithmExpr | null;
}
interface ParenArithm extends BaseNode {
  type: 'ParenArithm';
  lparen: Pos;
  rparen: Pos;
  x: ArithmExpr | null;
}
interface FlagsArithm extends BaseNode {
  type: 'FlagsArithm';
  flags: Lit | null;
  x: ArithmExpr | null;
}
interface CallArithm extends BaseNode {
  type: 'CallArithm';
  name: Lit | null;
  lparen: Pos;
  rparen: Pos;
  args: ArithmExpr[];
}
interface CaseClause extends BaseNode {
  type: 'CaseClause';
  case: Pos;
  in: Pos;
  esac: Pos;
  braces: boolean;
  word: Word | null;
  items: CaseItem[];
  lastComments: Comment[];
}
interface CaseItem extends BaseNode {
  type: 'CaseItem';
  op: CaseOperator;
  opPos: Pos;
  comments: Comment[];
  patterns: Word[];
  stmts: Stmt[];
  lastComments: Comment[];
}
interface TestClause extends BaseNode {
  type: 'TestClause';
  left: Pos;
  right: Pos;
  x: TestExpr | null;
}
interface BinaryTest extends BaseNode {
  type: 'BinaryTest';
  opPos: Pos;
  op: BinTestOperator;
  x: TestExpr | null;
  y: TestExpr | null;
}
interface UnaryTest extends BaseNode {
  type: 'UnaryTest';
  opPos: Pos;
  op: UnTestOperator;
  x: TestExpr | null;
}
interface ParenTest extends BaseNode {
  type: 'ParenTest';
  lparen: Pos;
  rparen: Pos;
  x: TestExpr | null;
}
interface DeclClause extends BaseNode {
  type: 'DeclClause';
  variant: Lit | null;
  args: Assign[];
  assigns: Assign[];
}
interface ArrayExpr extends BaseNode {
  type: 'ArrayExpr';
  lparen: Pos;
  rparen: Pos;
  elems: ArrayElem[];
  lastComments: Comment[];
}
interface ArrayElem extends BaseNode {
  type: 'ArrayElem';
  index: ArithmExpr | null;
  value: Word | null;
  comments: Comment[];
}
interface ExtGlob extends BaseNode {
  type: 'ExtGlob';
  opPos: Pos;
  op: GlobOperator;
  pattern: Lit | null;
}
interface ProcSubst extends BaseNode {
  type: 'ProcSubst';
  opPos: Pos;
  rparen: Pos;
  op: ProcOperator;
  stmts: Stmt[];
  lastComments: Comment[];
}
interface TimeClause extends BaseNode {
  type: 'TimeClause';
  time: Pos;
  posixFormat: boolean;
  stmt: Stmt | null;
}
interface CoprocClause extends BaseNode {
  type: 'CoprocClause';
  coproc: Pos;
  name: Word | null;
  stmt: Stmt | null;
}
interface LetClause extends BaseNode {
  type: 'LetClause';
  let: Pos;
  exprs: ArithmExpr[];
}
interface BraceExp extends BaseNode {
  type: 'BraceExp';
  lbrace: Pos;
  rbrace: Pos;
  sequence: boolean;
  elems: Word[];
}
interface TestDecl extends BaseNode {
  type: 'TestDecl';
  position: Pos;
  description: Word | null;
  body: Stmt | null;
}
type Command = ArithmCmd | BinaryCmd | Block | CallExpr | CaseClause | CoprocClause | DeclClause | ForClause | FuncDecl | IfClause | LetClause | RepeatClause | Subshell | TestClause | TestDecl | TimeClause | TryClause | WhileClause;
type WordPart = ArithmExp | BraceExp | CmdSubst | DblQuoted | ExtGlob | Lit | ParamExp | ProcSubst | SglQuoted;
type Loop = CStyleLoop | WordIter;
type ArithmExpr = BinaryArithm | CallArithm | FlagsArithm | ParenArithm | UnaryArithm | Word;
type TestExpr = BinaryTest | ParenTest | UnaryTest | Word;
type Node = ArithmCmd | ArithmExp | ArrayElem | ArrayExpr | Assign | BinaryArithm | BinaryCmd | BinaryTest | Block | BraceExp | CallArithm | CallExpr | CaseClause | CaseItem | CmdSubst | Comment | CoprocClause | CStyleLoop | DblQuoted | DeclClause | ExtGlob | File | FlagsArithm | ForClause | FuncDecl | IfClause | LetClause | Lit | ParamExp | ParenArithm | ParenTest | ProcSubst | Redirect | RepeatClause | SglQuoted | Stmt | Subshell | TestClause | TestDecl | TimeClause | TryClause | UnaryArithm | UnaryTest | WhileClause | Word | WordIter;
type ValueOf<T> = T[keyof T];
declare const LangVariant: {
  /**
   * LangBash corresponds to the GNU Bash language, as described in its manual at
   * https://www.gnu.org/software/bash/manual/bash.html.
   *
   * We currently follow Bash version 5.2.
   *
   * Its string representation is "bash".
   *
   * Note: as of mvdan/sh v3.13, {@link LangVariant} values are bit flags (`1 << iota`) rather than
   * a sequential enum, so every value changed from the previous release.
   */
  readonly LangBash: 1;
  /**
   * LangPOSIX corresponds to the POSIX Shell language, as described at
   * https://pubs.opengroup.org/onlinepubs/9699919799/utilities/V3_chap02.html.
   *
   * Its string representation is "posix" or "sh".
   */
  readonly LangPOSIX: number;
  /**
   * LangMirBSDKorn corresponds to the MirBSD Korn Shell, also known as mksh, as described at
   * https://www.mirbsd.org/htman/i386/man1/mksh.htm. Note that it shares some features with Bash,
   * due to the shared ancestry that is ksh.
   *
   * We currently follow mksh version 59.
   *
   * Its string representation is "mksh".
   */
  readonly LangMirBSDKorn: number;
  /**
   * LangBats corresponds to the Bash Automated Testing System language, as described at
   * https://github.com/bats-core/bats-core. Note that it's just a small extension of the Bash
   * language.
   *
   * Its string representation is "bats".
   */
  readonly LangBats: number;
  /**
   * LangZsh corresponds to the Z shell, as described at https://www.zsh.org/.
   *
   * Note that its support in mvdan/sh is experimental and incomplete for now; see
   * https://github.com/mvdan/sh/issues/120. We currently follow Zsh version 5.9. Added in mvdan/sh
   * v3.13.0.
   *
   * Its string representation is "zsh".
   */
  readonly LangZsh: number;
  /**
   * LangAuto corresponds to automatic language detection, commonly used by end-user applications
   * like shfmt, which can guess a file's language variant given its filename or shebang.
   *
   * At this time, [Variant] does not support LangAuto.
   */
  readonly LangAuto: number;
};
type LangVariant = ValueOf<typeof LangVariant>;
interface ShParserOptions {
  /**
   * KeepComments makes the parser parse comments and attach them to nodes, as opposed to discarding
   * them.
   */
  keepComments?: boolean;
  /**
   * LangVariant describes a shell language variant to use when tokenizing and parsing shell code.
   * Defaults to {@link LangVariant.LangBash} when omitted.
   */
  variant?: LangVariant;
  /**
   * StopAt configures the lexer to stop at an arbitrary word, treating it as if it were the end of
   * the input. It can contain any characters except whitespace, and cannot be over four bytes in
   * size.
   *
   * This can be useful to embed shell code within another language, as one can use a special word
   * to mark the delimiters between the two.
   *
   * As a word, it will only apply when following whitespace or a separating token. For example,
   * StopAt("$$") will act on the inputs "foo $$" and "foo;$$", but not on "foo '$$'".
   *
   * The match is done by prefix, so the example above will also act on "foo $$bar".
   */
  stopAt?: string;
  /**
   * RecoverErrors allows the parser to skip up to a maximum number of errors in the given input on
   * a best-effort basis. This can be useful to tab-complete an interactive shell prompt, or when
   * providing diagnostics on slightly incomplete shell source.
   *
   * Currently, this only helps with mandatory tokens from the shell grammar which are not present
   * in the input. They result in position fields or nodes whose position report [Pos.IsRecovered]
   * as true.
   *
   * For example, given the input
   *
   *     (foo |
   *
   * The result will contain two recovered positions; first, the pipe requires a statement to
   * follow, and as [Stmt.Pos] reports, the entire node is recovered. Second, the subshell needs to
   * be closed, so [Subshell.Rparen] is recovered.
   */
  recoverErrors?: number;
}
interface ShPrinterOptions {
  /** Simplify modifies the syntax tree to remove redundant shell syntax. */
  simplify?: boolean;
  /** Indent sets the number of spaces used for indentation. If set to 0, tabs will be used instead. */
  indent?: number;
  /**
   * BinaryNextLine will make binary operators appear on the next line when a binary command, such
   * as a pipe, spans multiple lines. A backslash will be used.
   */
  binaryNextLine?: boolean;
  /**
   * SwitchCaseIndent will make switch cases be indented. As such, switch case bodies will be two
   * levels deeper than the switch itself.
   */
  switchCaseIndent?: boolean;
  /**
   * SpaceRedirects will put a space after most redirection operators. The exceptions are '>&',
   * '<&', '>(', and '<('.
   */
  spaceRedirects?: boolean;
  /**
   * KeepPadding will keep most nodes and tokens in the same column that they were in the original
   * source. This allows the user to decide how to align and pad their code with spaces.
   *
   * Note that this feature is best-effort and will only keep the alignment stable, so it may need
   * some human help the first time it is run.
   *
   * @deprecated this formatting option is flawed and buggy, and often does
   * not result in what the user wants when the code gets complex enough.
   *
   * The next major version, v4, will remove this feature entirely.
   * See: https://github.com/mvdan/sh/issues/658
   */
  keepPadding?: boolean;
  /**
   * Minify will print programs in a way to save the most bytes possible. For example, indentation
   * and comments are skipped, and extra whitespace is avoided when possible.
   */
  minify?: boolean;
  /**
   * SingleLine will attempt to print programs in one line. For example, lists of commands or nested
   * blocks do not use newlines in this mode. Note that some newlines must still appear, such as
   * those following comments or around here-documents.
   *
   * Print's trailing newline when given a [*File] is not affected by this option.
   */
  singleLine?: boolean;
  /** FunctionNextLine will place a function's opening braces on the next line. */
  functionNextLine?: boolean;
}
interface ShSyntaxOptions extends ShParserOptions, ShPrinterOptions {}
interface ShOptions extends ShSyntaxOptions {
  filepath?: string;
  useTabs?: boolean;
  tabWidth?: number;
}
interface ShInteractiveOptions extends ShParserOptions {
  filepath?: string;
}
interface ShPrintOptions extends ShOptions {
  /** Format this source text instead of the current AST. */
  originalText?: string;
}
interface Pos {
  offset: number;
  line: number;
  column: number;
  /** Set when the parser recovered this position due to recoverErrors. */
  recovered?: boolean;
}
interface IParseError {
  filename?: string;
  incomplete: boolean;
  text: string;
  pos?: Pos;
}
interface InteractiveResult {
  ast: File;
  /** True when the next chunk is required, including when this chunk lacks a trailing newline. */
  incomplete: boolean;
  /**
   * Unconsumed suffix after this chunk (comments, whitespace, incomplete syntax). The parser reuses
   * it for the next write unless `reset()` intervenes. This is often non-empty even for a complete
   * chunk; use `incomplete`, not `remaining === ''`.
   */
  remaining: string;
}
interface InteractiveParser {
  readonly incomplete: boolean;
  write: (chunk: string) => InteractiveResult;
  reset: () => void;
}
interface AsyncInteractiveParser {
  readonly incomplete: boolean;
  write: (chunk: string) => Promise<InteractiveResult>;
  reset: () => void;
}
interface SplitBracesResult {
  word: Word;
  changed: boolean;
}
type PrintableNode = File | Stmt | Command | Word | WordPart | Assign;
type WebAssemblyBaseSource = Buffer | BufferSource;
type WebAssemblySource = WebAssemblyBaseSource | {
  headers?: {
    get(name: string): string | null;
  };
  arrayBuffer(): Promise<ArrayBuffer>;
};
type GetWebAssemblySource = () => Promise<WebAssemblySource> | WebAssemblySource;
type GetWebAssembly = WebAssemblyBaseSource | WebAssembly.Module | GetWebAssemblySource | GetWebAssemblyInstance;
type GetWebAssemblyInstance = (imports: WebAssembly.Imports) => Promise<WebAssembly.Instance> | WebAssembly.Instance;
/** A parser bound to one WASM runtime. */
interface Processor {
  (text: string, options?: ShOptions): Promise<File>;
  (text: string, options?: ShOptions & {
    print: true;
  }): Promise<string>;
  (node: PrintableNode, options?: ShPrintOptions): Promise<string>;
  splitBraces: (word: Word) => Promise<SplitBracesResult>;
  createInteractiveParser: (options?: ShInteractiveOptions) => AsyncInteractiveParser;
  /** Loads and initializes the WASM runtime. Repeated calls share one initialization. */
  init(): Promise<void>;
}
/**
 * Creates an async processor. A function with zero parameters is treated as a source loader; a
 * function with parameters is treated as a `(imports) => WebAssembly.Instance` factory.
 */
declare const getProcessor: (getWasm: GetWebAssembly) => Processor;
/** Called when entering a node. Return `false` to skip its children. */
type WalkEnter = (node: Node, parent: Node | null, prop: string | null, index: number | null) => boolean | void;
/**
 * Called after a node's children, or immediately after `enter` skipped them. Return `false` to stop
 * the walk.
 */
type WalkExit = (node: Node, parent: Node | null, prop: string | null, index: number | null) => boolean | void;
/** Visitor object form; `exit` is required. */
interface WalkVisitors {
  enter?: WalkEnter;
  exit: WalkExit;
}
/**
 * Walks the syntax tree in depth-first order.
 *
 * A function visitor is treated as `enter`. An object visitor may provide `enter` and must provide
 * `exit`. `enter` runs before children; `exit` runs after them. Returning `false` from `enter`
 * skips that node's children but still calls `exit`; returning `false` from `exit` stops the walk.
 *
 * `parent` is null at the root. `prop` is the key in the nearest enclosing object (which may be a
 * non-node wrapper), and `index` is its array index; both are null when absent.
 *
 * Traversal is not a snapshot of the whole tree: a container's object entries are captured when the
 * walk reaches that container, after its `enter` callback. Edits made before then are seen, but
 * replacing a property after its container was captured does not affect that walk. Mutating arrays
 * while they are being walked is unspecified; collect structural edits and apply them after the
 * walk.
 */
declare function walk(value: unknown, enter: WalkEnter): void;
declare function walk(value: unknown, visitors: WalkVisitors): void;
/** Reports whether an error was caused by incomplete shell source. */
declare const isIncomplete: (error: unknown) => boolean;
/**
 * Builds a converter from a source string's UTF-8 byte offsets to UTF-16 code-unit offsets. Byte
 * offsets inside a multi-byte character map to the start of that character; offsets outside the
 * string are clamped.
 */
declare const createSourceIndex: (text: string) => ((byteOffset: number) => number);
/** Stable error codes for callers that should not depend on messages. */
declare const ErrorCode: {
  readonly Parse: "SH_SYNTAX_PARSE";
  readonly Language: "SH_SYNTAX_LANGUAGE";
  readonly Input: "SH_SYNTAX_INPUT";
  readonly Print: "SH_SYNTAX_PRINT";
  readonly SplitBraces: "SH_SYNTAX_SPLIT_BRACES";
};
type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];
declare class ShSyntaxError extends SyntaxError {
  readonly code: ErrorCode;
  name: string;
  constructor(code: ErrorCode, message: string);
}
declare class ParseError extends ShSyntaxError implements IParseError {
  name: string;
  filename?: string;
  incomplete: boolean;
  text: string;
  pos?: Pos;
  constructor({ filename, incomplete, text, pos }: IParseError);
}
declare class InputError extends TypeError {
  readonly code: "SH_SYNTAX_INPUT";
  name: string;
}
export { CoprocClause as $, ShSyntaxOptions as A, UnaryTest as At, BinaryArithm as B, ParExpOperator as Bt, Pos as C, Subshell as Ct, ShParserOptions as D, TimeClause as Dt, ShOptions as E, TestExpr as Et, ArithmExpr as F, BinAritOperator as Ft, CStyleLoop as G, UnTestOperator as Gt, BinaryTest as H, ProcOperator as Ht, ArrayElem as I, BinCmdOperator as It, CaseClause as J, CallArithm as K, ArrayExpr as L, BinTestOperator as Lt, ValueOf as M, Word as Mt, ArithmCmd as N, WordIter as Nt, ShPrintOptions as O, TryClause as Ot, ArithmExp as P, WordPart as Pt, Comment as Q, Assign as R, CaseOperator as Rt, LangVariant as S, Stmt as St, ShInteractiveOptions as T, TestDecl as Tt, Block as U, RedirOperator as Ut, BinaryCmd as V, ParNamesOperator as Vt, BraceExp as W, UnAritOperator as Wt, CmdSubst as X, CaseItem as Y, Command as Z, getProcessor as _, Redirect as _t, createSourceIndex as a, FlagsArithm as at, InteractiveParser as b, SglQuoted as bt, WalkVisitors as c, IfClause as ct, GetWebAssembly as d, Loop as dt, DblQuoted as et, GetWebAssemblyInstance as f, Node as ft, WebAssemblySource as g, ProcSubst as gt, WebAssemblyBaseSource as h, ParenTest as ht, ShSyntaxError as i, File as it, SplitBracesResult as j, WhileClause as jt, ShPrinterOptions as k, UnaryArithm as kt, isIncomplete as l, LetClause as lt, Processor as m, ParenArithm as mt, InputError as n, Expansion as nt, WalkEnter as o, ForClause as ot, GetWebAssemblySource as p, ParamExp as pt, CallExpr as q, ParseError as r, ExtGlob as rt, WalkExit as s, FuncDecl as st, ErrorCode as t, DeclClause as tt, walk as u, Lit as ut, AsyncInteractiveParser as v, RepeatClause as vt, PrintableNode as w, TestClause as wt, InteractiveResult as x, Slice as xt, IParseError as y, Replace as yt, BaseNode as z, GlobOperator as zt };