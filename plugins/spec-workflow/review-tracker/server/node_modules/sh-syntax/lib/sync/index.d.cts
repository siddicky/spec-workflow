import { $ as CoprocClause, A as ShSyntaxOptions, At as UnaryTest, B as BinaryArithm, Bt as ParExpOperator, C as Pos, Ct as Subshell, D as ShParserOptions, Dt as TimeClause, E as ShOptions, Et as TestExpr, F as ArithmExpr, Ft as BinAritOperator, G as CStyleLoop, Gt as UnTestOperator, H as BinaryTest, Ht as ProcOperator, I as ArrayElem, It as BinCmdOperator, J as CaseClause, K as CallArithm, L as ArrayExpr, Lt as BinTestOperator, M as ValueOf, Mt as Word, N as ArithmCmd, Nt as WordIter, O as ShPrintOptions, Ot as TryClause, P as ArithmExp, Pt as WordPart, Q as Comment, R as Assign, Rt as CaseOperator, S as LangVariant, St as Stmt, T as ShInteractiveOptions, Tt as TestDecl, U as Block, Ut as RedirOperator, V as BinaryCmd, Vt as ParNamesOperator, W as BraceExp, Wt as UnAritOperator, X as CmdSubst, Y as CaseItem, Z as Command, _t as Redirect, a as createSourceIndex, at as FlagsArithm, b as InteractiveParser, bt as SglQuoted, c as WalkVisitors, ct as IfClause, dt as Loop, et as DblQuoted, ft as Node, gt as ProcSubst, h as WebAssemblyBaseSource, ht as ParenTest, i as ShSyntaxError, it as File, j as SplitBracesResult, jt as WhileClause, k as ShPrinterOptions, kt as UnaryArithm, l as isIncomplete, lt as LetClause, mt as ParenArithm, n as InputError, nt as Expansion, o as WalkEnter, ot as ForClause, pt as ParamExp, q as CallExpr, r as ParseError, rt as ExtGlob, s as WalkExit, st as FuncDecl, t as ErrorCode, tt as DeclClause, u as walk, ut as Lit, v as AsyncInteractiveParser, vt as RepeatClause, w as PrintableNode, wt as TestClause, x as InteractiveResult, xt as Slice, y as IParseError, yt as Replace, z as BaseNode, zt as GlobOperator } from "../common-BiGTp6ve.cjs";
export type GetWebAssemblySource = () => WebAssemblyBaseSource | WebAssembly.Module;
export type GetWebAssembly = GetWebAssemblySource | WebAssemblyBaseSource | WebAssembly.Module;
export interface Processor {
  (text: string, options: ShOptions & {
    print: true;
  }): string;
  (text: string, options?: ShOptions): File;
  (node: PrintableNode, options?: ShPrintOptions): string;
  splitBraces: (word: Word) => SplitBracesResult;
  createInteractiveParser: (options?: ShInteractiveOptions) => InteractiveParser;
}
/**
 * Creates a synchronous processor from WASM bytes, a synchronous loader, or a compiled module.
 *
 * The Go runtime is created once and reused. Standard Go WASM uses the normal Go GC, so the
 * instance can serve repeated synchronous calls.
 */
export declare const getProcessor: (getWasm: GetWebAssembly) => Processor;
export declare const processor: Processor;
export declare const parse: (text: string, options?: ShOptions) => File, print: {
  (text: string, options?: ShOptions): string;
  (node: PrintableNode, options?: ShPrintOptions): string;
};
export declare const splitBraces: (word: Word) => SplitBracesResult, createInteractiveParser: (options?: ShInteractiveOptions) => InteractiveParser;
export { type ArithmCmd, type ArithmExp, type ArithmExpr, type ArrayElem, type ArrayExpr, type Assign, AsyncInteractiveParser, type BaseNode, BinAritOperator, BinCmdOperator, BinTestOperator, type BinaryArithm, type BinaryCmd, type BinaryTest, type Block, type BraceExp, type CStyleLoop, type CallArithm, type CallExpr, type CaseClause, type CaseItem, CaseOperator, type CmdSubst, type Command, type Comment, type CoprocClause, type DblQuoted, type DeclClause, ErrorCode, type Expansion, type ExtGlob, type File, type FlagsArithm, type ForClause, type FuncDecl, GlobOperator, IParseError, type IfClause, InputError, InteractiveParser, InteractiveResult, LangVariant, type LetClause, type Lit, type Loop, type Node, ParExpOperator, ParNamesOperator, type ParamExp, type ParenArithm, type ParenTest, ParseError, Pos, PrintableNode, ProcOperator, type ProcSubst, RedirOperator, type Redirect, type RepeatClause, type Replace, type SglQuoted, ShInteractiveOptions, ShOptions, ShParserOptions, ShPrintOptions, ShPrinterOptions, ShSyntaxError, ShSyntaxOptions, type Slice, SplitBracesResult, type Stmt, type Subshell, type TestClause, type TestDecl, type TestExpr, type TimeClause, type TryClause, UnAritOperator, UnTestOperator, type UnaryArithm, type UnaryTest, ValueOf, WalkEnter, WalkExit, WalkVisitors, type WhileClause, type Word, type WordIter, type WordPart, createSourceIndex, isIncomplete, walk };