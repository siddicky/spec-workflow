/** Stable error codes for callers that should not depend on messages. */
export const ErrorCode = {
    Parse: 'SH_SYNTAX_PARSE',
    Language: 'SH_SYNTAX_LANGUAGE',
    Input: 'SH_SYNTAX_INPUT',
    Print: 'SH_SYNTAX_PRINT',
    SplitBraces: 'SH_SYNTAX_SPLIT_BRACES',
};
export class ShSyntaxError extends SyntaxError {
    constructor(code, message) {
        super(message);
        this.name = 'ShSyntaxError';
        this.code = code;
    }
}
export class ParseError extends ShSyntaxError {
    constructor({ filename, incomplete, text, pos }) {
        super(ErrorCode.Parse, text);
        this.name = 'ParseError';
        this.filename = filename;
        this.incomplete = incomplete;
        this.text = text;
        this.pos = pos;
    }
}
export class InputError extends TypeError {
    constructor() {
        super(...arguments);
        this.code = ErrorCode.Input;
        this.name = 'InputError';
    }
}
export * from './ast.js';
export * from './source.js';
export * from './types.js';
