import type { IParseError, Pos } from './types.js';
/** Stable error codes for callers that should not depend on messages. */
export declare const ErrorCode: {
    readonly Parse: 'SH_SYNTAX_PARSE';
    readonly Language: 'SH_SYNTAX_LANGUAGE';
    readonly Input: 'SH_SYNTAX_INPUT';
    readonly Print: 'SH_SYNTAX_PRINT';
    readonly SplitBraces: 'SH_SYNTAX_SPLIT_BRACES';
};
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];
export declare class ShSyntaxError extends SyntaxError {
    readonly code: ErrorCode;
    name: string;
    constructor(code: ErrorCode, message: string);
}
export declare class ParseError extends ShSyntaxError implements IParseError {
    name: string;
    filename?: string;
    incomplete: boolean;
    text: string;
    pos?: Pos;
    constructor({ filename, incomplete, text, pos }: IParseError);
}
export declare class InputError extends TypeError {
    readonly code: "SH_SYNTAX_INPUT";
    name: string;
}
export * from './ast.js';
export * from './source.js';
export * from './types.js';
