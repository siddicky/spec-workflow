export type WireTypeName = 'File' | 'Comment' | 'Stmt' | 'Assign' | 'Redirect' | 'CallExpr' | 'Subshell' | 'Block' | 'TryClause' | 'IfClause' | 'WhileClause' | 'ForClause' | 'RepeatClause' | 'WordIter' | 'CStyleLoop' | 'BinaryCmd' | 'FuncDecl' | 'Word' | 'Lit' | 'SglQuoted' | 'DblQuoted' | 'CmdSubst' | 'ParamExp' | 'Slice' | 'Replace' | 'Expansion' | 'ArithmExp' | 'ArithmCmd' | 'BinaryArithm' | 'UnaryArithm' | 'ParenArithm' | 'FlagsArithm' | 'CallArithm' | 'CaseClause' | 'CaseItem' | 'TestClause' | 'BinaryTest' | 'UnaryTest' | 'ParenTest' | 'DeclClause' | 'ArrayExpr' | 'ArrayElem' | 'ExtGlob' | 'ProcSubst' | 'TimeClause' | 'CoprocClause' | 'LetClause' | 'BraceExp' | 'TestDecl';
export type WireInterfaceName = 'ArithmExpr' | 'Command' | 'Loop' | 'TestExpr' | 'WordPart';
export type WireField = {
    k: 'string' | 'bool' | 'uint' | 'pos';
} | {
    k: 'ref';
    t: WireTypeName;
    n?: boolean;
} | {
    k: 'iface';
    t: WireInterfaceName;
} | {
    k: 'slice';
    e: WireField;
};
export declare const WIRE_TYPES: {
    readonly ArithmCmd: 1;
    readonly ArithmExp: 2;
    readonly ArrayElem: 3;
    readonly ArrayExpr: 4;
    readonly Assign: 5;
    readonly BinaryArithm: 6;
    readonly BinaryCmd: 7;
    readonly BinaryTest: 8;
    readonly Block: 9;
    readonly BraceExp: 10;
    readonly CStyleLoop: 11;
    readonly CallArithm: 12;
    readonly CallExpr: 13;
    readonly CaseClause: 14;
    readonly CaseItem: 15;
    readonly CmdSubst: 16;
    readonly Comment: 17;
    readonly CoprocClause: 18;
    readonly DblQuoted: 19;
    readonly DeclClause: 20;
    readonly ExtGlob: 21;
    readonly File: 22;
    readonly FlagsArithm: 23;
    readonly ForClause: 24;
    readonly FuncDecl: 25;
    readonly IfClause: 26;
    readonly LetClause: 27;
    readonly Lit: 28;
    readonly ParamExp: 29;
    readonly ParenArithm: 30;
    readonly ParenTest: 31;
    readonly ProcSubst: 32;
    readonly Redirect: 33;
    readonly RepeatClause: 34;
    readonly SglQuoted: 35;
    readonly Stmt: 36;
    readonly Subshell: 37;
    readonly TestClause: 38;
    readonly TestDecl: 39;
    readonly TimeClause: 40;
    readonly TryClause: 41;
    readonly UnaryArithm: 42;
    readonly UnaryTest: 43;
    readonly WhileClause: 44;
    readonly Word: 45;
    readonly WordIter: 46;
};
export type WireNodeName = keyof typeof WIRE_TYPES;
export declare const WIRE_SCHEMA: {
    readonly File: {
        readonly node: true;
        readonly fields: readonly [readonly ["name", {
            readonly k: 'string';
        }], readonly ["stmts", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Stmt';
                readonly n: true;
            };
        }], readonly ["lastComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }]];
    };
    readonly Comment: {
        readonly node: true;
        readonly fields: readonly [readonly ["hash", {
            readonly k: 'pos';
        }], readonly ["text", {
            readonly k: 'string';
        }]];
    };
    readonly Stmt: {
        readonly node: true;
        readonly fields: readonly [readonly ["comments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }], readonly ["cmd", {
            readonly k: 'iface';
            readonly t: 'Command';
        }], readonly ["position", {
            readonly k: 'pos';
        }], readonly ["semicolon", {
            readonly k: 'pos';
        }], readonly ["negated", {
            readonly k: 'bool';
        }], readonly ["background", {
            readonly k: 'bool';
        }], readonly ["coprocess", {
            readonly k: 'bool';
        }], readonly ["disown", {
            readonly k: 'bool';
        }], readonly ["redirs", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Redirect';
                readonly n: true;
            };
        }]];
    };
    readonly Assign: {
        readonly node: true;
        readonly fields: readonly [readonly ["append", {
            readonly k: 'bool';
        }], readonly ["naked", {
            readonly k: 'bool';
        }], readonly ["name", {
            readonly k: 'ref';
            readonly t: 'Lit';
            readonly n: true;
        }], readonly ["index", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }], readonly ["value", {
            readonly k: 'ref';
            readonly t: 'Word';
            readonly n: true;
        }], readonly ["array", {
            readonly k: 'ref';
            readonly t: 'ArrayExpr';
            readonly n: true;
        }]];
    };
    readonly Redirect: {
        readonly node: true;
        readonly fields: readonly [readonly ["opPos", {
            readonly k: 'pos';
        }], readonly ["closePos", {
            readonly k: 'pos';
        }], readonly ["op", {
            readonly k: 'uint';
        }], readonly ["n", {
            readonly k: 'ref';
            readonly t: 'Lit';
            readonly n: true;
        }], readonly ["word", {
            readonly k: 'ref';
            readonly t: 'Word';
            readonly n: true;
        }], readonly ["hdoc", {
            readonly k: 'ref';
            readonly t: 'Word';
            readonly n: true;
        }]];
    };
    readonly CallExpr: {
        readonly node: true;
        readonly fields: readonly [readonly ["assigns", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Assign';
                readonly n: true;
            };
        }], readonly ["args", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Word';
                readonly n: true;
            };
        }]];
    };
    readonly Subshell: {
        readonly node: true;
        readonly fields: readonly [readonly ["lparen", {
            readonly k: 'pos';
        }], readonly ["rparen", {
            readonly k: 'pos';
        }], readonly ["stmts", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Stmt';
                readonly n: true;
            };
        }], readonly ["lastComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }]];
    };
    readonly Block: {
        readonly node: true;
        readonly fields: readonly [readonly ["lbrace", {
            readonly k: 'pos';
        }], readonly ["rbrace", {
            readonly k: 'pos';
        }], readonly ["stmts", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Stmt';
                readonly n: true;
            };
        }], readonly ["lastComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }]];
    };
    readonly TryClause: {
        readonly node: true;
        readonly fields: readonly [readonly ["try", {
            readonly k: 'ref';
            readonly t: 'Block';
            readonly n: true;
        }], readonly ["alwaysPos", {
            readonly k: 'pos';
        }], readonly ["always", {
            readonly k: 'ref';
            readonly t: 'Block';
            readonly n: true;
        }]];
    };
    readonly IfClause: {
        readonly node: true;
        readonly fields: readonly [readonly ["position", {
            readonly k: 'pos';
        }], readonly ["thenPos", {
            readonly k: 'pos';
        }], readonly ["fiPos", {
            readonly k: 'pos';
        }], readonly ["cond", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Stmt';
                readonly n: true;
            };
        }], readonly ["condComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }], readonly ["then", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Stmt';
                readonly n: true;
            };
        }], readonly ["thenComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }], readonly ["else", {
            readonly k: 'ref';
            readonly t: 'IfClause';
            readonly n: true;
        }], readonly ["lastComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }]];
    };
    readonly WhileClause: {
        readonly node: true;
        readonly fields: readonly [readonly ["whilePos", {
            readonly k: 'pos';
        }], readonly ["doPos", {
            readonly k: 'pos';
        }], readonly ["donePos", {
            readonly k: 'pos';
        }], readonly ["until", {
            readonly k: 'bool';
        }], readonly ["cond", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Stmt';
                readonly n: true;
            };
        }], readonly ["condComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }], readonly ["do", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Stmt';
                readonly n: true;
            };
        }], readonly ["doComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }]];
    };
    readonly ForClause: {
        readonly node: true;
        readonly fields: readonly [readonly ["forPos", {
            readonly k: 'pos';
        }], readonly ["doPos", {
            readonly k: 'pos';
        }], readonly ["donePos", {
            readonly k: 'pos';
        }], readonly ["select", {
            readonly k: 'bool';
        }], readonly ["braces", {
            readonly k: 'bool';
        }], readonly ["loop", {
            readonly k: 'iface';
            readonly t: 'Loop';
        }], readonly ["do", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Stmt';
                readonly n: true;
            };
        }], readonly ["doComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }]];
    };
    readonly RepeatClause: {
        readonly node: true;
        readonly fields: readonly [readonly ["repeatPos", {
            readonly k: 'pos';
        }], readonly ["doPos", {
            readonly k: 'pos';
        }], readonly ["donePos", {
            readonly k: 'pos';
        }], readonly ["braces", {
            readonly k: 'bool';
        }], readonly ["count", {
            readonly k: 'ref';
            readonly t: 'Word';
            readonly n: true;
        }], readonly ["do", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Stmt';
                readonly n: true;
            };
        }], readonly ["doComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }]];
    };
    readonly WordIter: {
        readonly node: true;
        readonly fields: readonly [readonly ["name", {
            readonly k: 'ref';
            readonly t: 'Lit';
            readonly n: true;
        }], readonly ["names", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Lit';
                readonly n: true;
            };
        }], readonly ["inPos", {
            readonly k: 'pos';
        }], readonly ["items", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Word';
                readonly n: true;
            };
        }]];
    };
    readonly CStyleLoop: {
        readonly node: true;
        readonly fields: readonly [readonly ["lparen", {
            readonly k: 'pos';
        }], readonly ["rparen", {
            readonly k: 'pos';
        }], readonly ["init", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }], readonly ["cond", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }], readonly ["post", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }]];
    };
    readonly BinaryCmd: {
        readonly node: true;
        readonly fields: readonly [readonly ["opPos", {
            readonly k: 'pos';
        }], readonly ["op", {
            readonly k: 'uint';
        }], readonly ["x", {
            readonly k: 'ref';
            readonly t: 'Stmt';
            readonly n: true;
        }], readonly ["y", {
            readonly k: 'ref';
            readonly t: 'Stmt';
            readonly n: true;
        }]];
    };
    readonly FuncDecl: {
        readonly node: true;
        readonly fields: readonly [readonly ["position", {
            readonly k: 'pos';
        }], readonly ["rsrvWord", {
            readonly k: 'bool';
        }], readonly ["parens", {
            readonly k: 'bool';
        }], readonly ["name", {
            readonly k: 'ref';
            readonly t: 'Lit';
            readonly n: true;
        }], readonly ["names", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Lit';
                readonly n: true;
            };
        }], readonly ["body", {
            readonly k: 'ref';
            readonly t: 'Stmt';
            readonly n: true;
        }], readonly ["args", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Word';
                readonly n: true;
            };
        }]];
    };
    readonly Word: {
        readonly node: true;
        readonly fields: readonly [readonly ["parts", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'iface';
                readonly t: 'WordPart';
            };
        }]];
    };
    readonly Lit: {
        readonly node: true;
        readonly fields: readonly [readonly ["valuePos", {
            readonly k: 'pos';
        }], readonly ["valueEnd", {
            readonly k: 'pos';
        }], readonly ["value", {
            readonly k: 'string';
        }]];
    };
    readonly SglQuoted: {
        readonly node: true;
        readonly fields: readonly [readonly ["left", {
            readonly k: 'pos';
        }], readonly ["right", {
            readonly k: 'pos';
        }], readonly ["dollar", {
            readonly k: 'bool';
        }], readonly ["value", {
            readonly k: 'string';
        }]];
    };
    readonly DblQuoted: {
        readonly node: true;
        readonly fields: readonly [readonly ["left", {
            readonly k: 'pos';
        }], readonly ["right", {
            readonly k: 'pos';
        }], readonly ["dollar", {
            readonly k: 'bool';
        }], readonly ["parts", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'iface';
                readonly t: 'WordPart';
            };
        }]];
    };
    readonly CmdSubst: {
        readonly node: true;
        readonly fields: readonly [readonly ["left", {
            readonly k: 'pos';
        }], readonly ["right", {
            readonly k: 'pos';
        }], readonly ["stmts", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Stmt';
                readonly n: true;
            };
        }], readonly ["lastComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }], readonly ["backquotes", {
            readonly k: 'bool';
        }], readonly ["tempFile", {
            readonly k: 'bool';
        }], readonly ["replyVar", {
            readonly k: 'bool';
        }]];
    };
    readonly ParamExp: {
        readonly node: true;
        readonly fields: readonly [readonly ["dollar", {
            readonly k: 'pos';
        }], readonly ["rbrace", {
            readonly k: 'pos';
        }], readonly ["short", {
            readonly k: 'bool';
        }], readonly ["flags", {
            readonly k: 'ref';
            readonly t: 'Lit';
            readonly n: true;
        }], readonly ["excl", {
            readonly k: 'bool';
        }], readonly ["length", {
            readonly k: 'bool';
        }], readonly ["width", {
            readonly k: 'bool';
        }], readonly ["isSet", {
            readonly k: 'bool';
        }], readonly ["split", {
            readonly k: 'uint';
        }], readonly ["globSubst", {
            readonly k: 'uint';
        }], readonly ["rcExpand", {
            readonly k: 'uint';
        }], readonly ["param", {
            readonly k: 'ref';
            readonly t: 'Lit';
            readonly n: true;
        }], readonly ["nestedParam", {
            readonly k: 'iface';
            readonly t: 'WordPart';
        }], readonly ["index", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }], readonly ["subscripts", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'iface';
                readonly t: 'ArithmExpr';
            };
        }], readonly ["modifiers", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Lit';
                readonly n: true;
            };
        }], readonly ["slice", {
            readonly k: 'ref';
            readonly t: 'Slice';
            readonly n: true;
        }], readonly ["repl", {
            readonly k: 'ref';
            readonly t: 'Replace';
            readonly n: true;
        }], readonly ["names", {
            readonly k: 'uint';
        }], readonly ["exp", {
            readonly k: 'ref';
            readonly t: 'Expansion';
            readonly n: true;
        }]];
    };
    readonly Slice: {
        readonly node: false;
        readonly fields: readonly [readonly ["offset", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }], readonly ["length", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }]];
    };
    readonly Replace: {
        readonly node: false;
        readonly fields: readonly [readonly ["all", {
            readonly k: 'bool';
        }], readonly ["orig", {
            readonly k: 'ref';
            readonly t: 'Word';
            readonly n: true;
        }], readonly ["with", {
            readonly k: 'ref';
            readonly t: 'Word';
            readonly n: true;
        }]];
    };
    readonly Expansion: {
        readonly node: false;
        readonly fields: readonly [readonly ["op", {
            readonly k: 'uint';
        }], readonly ["word", {
            readonly k: 'ref';
            readonly t: 'Word';
            readonly n: true;
        }]];
    };
    readonly ArithmExp: {
        readonly node: true;
        readonly fields: readonly [readonly ["left", {
            readonly k: 'pos';
        }], readonly ["right", {
            readonly k: 'pos';
        }], readonly ["bracket", {
            readonly k: 'bool';
        }], readonly ["unsigned", {
            readonly k: 'bool';
        }], readonly ["x", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }]];
    };
    readonly ArithmCmd: {
        readonly node: true;
        readonly fields: readonly [readonly ["left", {
            readonly k: 'pos';
        }], readonly ["right", {
            readonly k: 'pos';
        }], readonly ["unsigned", {
            readonly k: 'bool';
        }], readonly ["x", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }]];
    };
    readonly BinaryArithm: {
        readonly node: true;
        readonly fields: readonly [readonly ["opPos", {
            readonly k: 'pos';
        }], readonly ["op", {
            readonly k: 'uint';
        }], readonly ["x", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }], readonly ["y", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }]];
    };
    readonly UnaryArithm: {
        readonly node: true;
        readonly fields: readonly [readonly ["opPos", {
            readonly k: 'pos';
        }], readonly ["op", {
            readonly k: 'uint';
        }], readonly ["post", {
            readonly k: 'bool';
        }], readonly ["x", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }]];
    };
    readonly ParenArithm: {
        readonly node: true;
        readonly fields: readonly [readonly ["lparen", {
            readonly k: 'pos';
        }], readonly ["rparen", {
            readonly k: 'pos';
        }], readonly ["x", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }]];
    };
    readonly FlagsArithm: {
        readonly node: true;
        readonly fields: readonly [readonly ["flags", {
            readonly k: 'ref';
            readonly t: 'Lit';
            readonly n: true;
        }], readonly ["x", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }]];
    };
    readonly CallArithm: {
        readonly node: true;
        readonly fields: readonly [readonly ["name", {
            readonly k: 'ref';
            readonly t: 'Lit';
            readonly n: true;
        }], readonly ["lparen", {
            readonly k: 'pos';
        }], readonly ["rparen", {
            readonly k: 'pos';
        }], readonly ["args", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'iface';
                readonly t: 'ArithmExpr';
            };
        }]];
    };
    readonly CaseClause: {
        readonly node: true;
        readonly fields: readonly [readonly ["case", {
            readonly k: 'pos';
        }], readonly ["in", {
            readonly k: 'pos';
        }], readonly ["esac", {
            readonly k: 'pos';
        }], readonly ["braces", {
            readonly k: 'bool';
        }], readonly ["word", {
            readonly k: 'ref';
            readonly t: 'Word';
            readonly n: true;
        }], readonly ["items", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'CaseItem';
                readonly n: true;
            };
        }], readonly ["lastComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }]];
    };
    readonly CaseItem: {
        readonly node: true;
        readonly fields: readonly [readonly ["op", {
            readonly k: 'uint';
        }], readonly ["opPos", {
            readonly k: 'pos';
        }], readonly ["comments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }], readonly ["patterns", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Word';
                readonly n: true;
            };
        }], readonly ["stmts", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Stmt';
                readonly n: true;
            };
        }], readonly ["lastComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }]];
    };
    readonly TestClause: {
        readonly node: true;
        readonly fields: readonly [readonly ["left", {
            readonly k: 'pos';
        }], readonly ["right", {
            readonly k: 'pos';
        }], readonly ["x", {
            readonly k: 'iface';
            readonly t: 'TestExpr';
        }]];
    };
    readonly BinaryTest: {
        readonly node: true;
        readonly fields: readonly [readonly ["opPos", {
            readonly k: 'pos';
        }], readonly ["op", {
            readonly k: 'uint';
        }], readonly ["x", {
            readonly k: 'iface';
            readonly t: 'TestExpr';
        }], readonly ["y", {
            readonly k: 'iface';
            readonly t: 'TestExpr';
        }]];
    };
    readonly UnaryTest: {
        readonly node: true;
        readonly fields: readonly [readonly ["opPos", {
            readonly k: 'pos';
        }], readonly ["op", {
            readonly k: 'uint';
        }], readonly ["x", {
            readonly k: 'iface';
            readonly t: 'TestExpr';
        }]];
    };
    readonly ParenTest: {
        readonly node: true;
        readonly fields: readonly [readonly ["lparen", {
            readonly k: 'pos';
        }], readonly ["rparen", {
            readonly k: 'pos';
        }], readonly ["x", {
            readonly k: 'iface';
            readonly t: 'TestExpr';
        }]];
    };
    readonly DeclClause: {
        readonly node: true;
        readonly fields: readonly [readonly ["variant", {
            readonly k: 'ref';
            readonly t: 'Lit';
            readonly n: true;
        }], readonly ["args", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Assign';
                readonly n: true;
            };
        }], readonly ["assigns", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Assign';
                readonly n: true;
            };
        }]];
    };
    readonly ArrayExpr: {
        readonly node: true;
        readonly fields: readonly [readonly ["lparen", {
            readonly k: 'pos';
        }], readonly ["rparen", {
            readonly k: 'pos';
        }], readonly ["elems", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'ArrayElem';
                readonly n: true;
            };
        }], readonly ["lastComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }]];
    };
    readonly ArrayElem: {
        readonly node: true;
        readonly fields: readonly [readonly ["index", {
            readonly k: 'iface';
            readonly t: 'ArithmExpr';
        }], readonly ["value", {
            readonly k: 'ref';
            readonly t: 'Word';
            readonly n: true;
        }], readonly ["comments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }]];
    };
    readonly ExtGlob: {
        readonly node: true;
        readonly fields: readonly [readonly ["opPos", {
            readonly k: 'pos';
        }], readonly ["op", {
            readonly k: 'uint';
        }], readonly ["pattern", {
            readonly k: 'ref';
            readonly t: 'Lit';
            readonly n: true;
        }]];
    };
    readonly ProcSubst: {
        readonly node: true;
        readonly fields: readonly [readonly ["opPos", {
            readonly k: 'pos';
        }], readonly ["rparen", {
            readonly k: 'pos';
        }], readonly ["op", {
            readonly k: 'uint';
        }], readonly ["stmts", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Stmt';
                readonly n: true;
            };
        }], readonly ["lastComments", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Comment';
                readonly n: false;
            };
        }]];
    };
    readonly TimeClause: {
        readonly node: true;
        readonly fields: readonly [readonly ["time", {
            readonly k: 'pos';
        }], readonly ["posixFormat", {
            readonly k: 'bool';
        }], readonly ["stmt", {
            readonly k: 'ref';
            readonly t: 'Stmt';
            readonly n: true;
        }]];
    };
    readonly CoprocClause: {
        readonly node: true;
        readonly fields: readonly [readonly ["coproc", {
            readonly k: 'pos';
        }], readonly ["name", {
            readonly k: 'ref';
            readonly t: 'Word';
            readonly n: true;
        }], readonly ["stmt", {
            readonly k: 'ref';
            readonly t: 'Stmt';
            readonly n: true;
        }]];
    };
    readonly LetClause: {
        readonly node: true;
        readonly fields: readonly [readonly ["let", {
            readonly k: 'pos';
        }], readonly ["exprs", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'iface';
                readonly t: 'ArithmExpr';
            };
        }]];
    };
    readonly BraceExp: {
        readonly node: true;
        readonly fields: readonly [readonly ["lbrace", {
            readonly k: 'pos';
        }], readonly ["rbrace", {
            readonly k: 'pos';
        }], readonly ["sequence", {
            readonly k: 'bool';
        }], readonly ["elems", {
            readonly k: 'slice';
            readonly e: {
                readonly k: 'ref';
                readonly t: 'Word';
                readonly n: true;
            };
        }]];
    };
    readonly TestDecl: {
        readonly node: true;
        readonly fields: readonly [readonly ["position", {
            readonly k: 'pos';
        }], readonly ["description", {
            readonly k: 'ref';
            readonly t: 'Word';
            readonly n: true;
        }], readonly ["body", {
            readonly k: 'ref';
            readonly t: 'Stmt';
            readonly n: true;
        }]];
    };
};
