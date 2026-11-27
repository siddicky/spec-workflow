import { ErrorCode, InputError, ParseError, ShSyntaxError } from './common.js';
import { LangVariant, } from './types.js';
import { decodeAST, encodeAST } from './wire.js';
const MAX_STOP_AT_BYTES = 4;
const STOP_AT_OPTION_OFFSET = 16;
const RESULT_HEADER_BYTES = 4;
const supportedVariants = new Set([
    LangVariant.LangBash,
    LangVariant.LangPOSIX,
    LangVariant.LangMirBSDKorn,
    LangVariant.LangBats,
    LangVariant.LangZsh,
]);
let encoder;
let decoder;
const normalizeExports = (exports) => {
    const memory = (exports.memory ?? exports.mem);
    return { ...exports, memory };
};
export const startGoRuntime = (go, instance) => {
    const exports = normalizeExports(instance.exports);
    if (!(exports.mem instanceof WebAssembly.Memory) ||
        typeof exports.run !== 'function') {
        throw new TypeError('getProcessor requires a Go WASM instance');
    }
    const run = go.run(instance);
    if (go.exited) {
        // Attach a handler before throwing so an already-rejected run is not unhandled.
        void run.catch(() => undefined);
        throw new Error('Go runtime exited during startup');
    }
    return { go, exports, run };
};
const readResult = (memory, resultPointer, resultLength) => {
    // eslint-disable-next-line unicorn/no-unsafe-buffer-conversion -- WASM linear memory
    const result = new Uint8Array(memory.buffer).subarray(resultPointer, resultPointer + resultLength);
    // eslint-disable-next-line unicorn/no-top-level-assignment-in-function -- lazy module cache
    decoder ??= new TextDecoder();
    const metadataLength = new DataView(result.buffer, result.byteOffset, RESULT_HEADER_BYTES).getUint32(0, true);
    const metadata = JSON.parse(decoder.decode(result.subarray(RESULT_HEADER_BYTES, RESULT_HEADER_BYTES + metadataLength)));
    if (metadata.parseError) {
        throw new ParseError(metadata.parseError);
    }
    if (metadata.message) {
        const errorCode = metadata.errorKind === 'print'
            ? ErrorCode.Print
            : metadata.errorKind === 'splitBraces'
                ? ErrorCode.SplitBraces
                : ErrorCode.Language;
        throw new ShSyntaxError(errorCode, metadata.message);
    }
    return {
        metadata,
        ast: result.subarray(RESULT_HEADER_BYTES + metadataLength),
    };
};
const writeOptions = ({ memory, wasmAlloc }, { keepComments = true, variant = LangVariant.LangBash, stopAt = '', recoverErrors = 0, useTabs = false, tabWidth = 2, simplify = false, indent = useTabs ? 0 : tabWidth, binaryNextLine = true, switchCaseIndent = true, spaceRedirects = true, keepPadding = false, minify = false, singleLine = false, functionNextLine = false, }, printOutput) => {
    // eslint-disable-next-line unicorn/no-top-level-assignment-in-function -- lazy module cache
    encoder ??= new TextEncoder();
    if (!supportedVariants.has(variant)) {
        throw new InputError(`Unsupported shell variant: ${variant}`);
    }
    const stopAtBytes = encoder.encode(stopAt);
    if (stopAtBytes.byteLength > MAX_STOP_AT_BYTES) {
        throw new InputError('stopAt must be at most 4 bytes');
    }
    const optionValues = [
        printOutput,
        keepComments,
        variant,
        recoverErrors,
        0,
        stopAtBytes.byteLength,
        simplify,
        indent,
        binaryNextLine,
        switchCaseIndent,
        spaceRedirects,
        keepPadding,
        minify,
        singleLine,
        functionNextLine,
    ];
    const optionsPointer = wasmAlloc(optionValues.length * Uint32Array.BYTES_PER_ELEMENT);
    const options = new DataView(memory.buffer, optionsPointer, optionValues.length * Uint32Array.BYTES_PER_ELEMENT);
    let optionOffset = 0;
    for (const value of optionValues) {
        options.setUint32(optionOffset, Number(value), true);
        optionOffset += Uint32Array.BYTES_PER_ELEMENT;
    }
    new Uint8Array(memory.buffer, optionsPointer + STOP_AT_OPTION_OFFSET, MAX_STOP_AT_BYTES).set(stopAtBytes);
    return optionsPointer;
};
export const invoke = (exports, textOrAst, options = {}) => {
    const { memory, wasmAlloc, wasmFree, process, printNode, resultLength } = exports;
    const { filepath = '', print = false, originalText } = options;
    // eslint-disable-next-line unicorn/no-top-level-assignment-in-function -- lazy module cache
    encoder ??= new TextEncoder();
    // eslint-disable-next-line unicorn/no-top-level-assignment-in-function -- lazy module cache
    decoder ??= new TextDecoder();
    if (textOrAst == null ||
        (typeof textOrAst !== 'string' && (typeof textOrAst !== 'object' || Array.isArray(textOrAst)))) {
        throw new InputError('expected shell source text or a syntax tree');
    }
    let text;
    let printOutput;
    let astBytes;
    if (typeof textOrAst === 'string') {
        text = textOrAst;
        printOutput = print;
    }
    else if (originalText == null) {
        astBytes = encodeAST(textOrAst);
        text = '';
        printOutput = true;
    }
    else {
        text = originalText;
        printOutput = true;
    }
    const textBytes = encoder.encode(text);
    const optionsPointer = writeOptions(exports, options, printOutput);
    let filePathPointer = 0;
    let filePathLength = 0;
    if (!astBytes) {
        const filePath = encoder.encode(filepath);
        filePathLength = filePath.byteLength;
        filePathPointer = wasmAlloc(filePathLength);
        // eslint-disable-next-line unicorn/no-unsafe-buffer-conversion -- WASM linear memory
        new Uint8Array(memory.buffer).set(filePath, filePathPointer);
    }
    const inputBytes = astBytes ?? textBytes;
    const textPointer = wasmAlloc(inputBytes.byteLength);
    // eslint-disable-next-line unicorn/no-unsafe-buffer-conversion -- WASM linear memory
    new Uint8Array(memory.buffer).set(inputBytes, textPointer);
    const resultPointer = astBytes
        ? printNode(textPointer, astBytes.byteLength, optionsPointer)
        : process(filePathPointer, filePathLength, textPointer, textBytes.byteLength, optionsPointer);
    if (!astBytes) {
        wasmFree(filePathPointer);
    }
    wasmFree(textPointer);
    wasmFree(optionsPointer);
    const { metadata, ast } = readResult(memory, resultPointer, resultLength());
    return printOutput ? metadata.text : decodeAST(ast);
};
export const invokeSplitBraces = ({ memory, wasmAlloc, wasmFree, splitBraces, resultLength }, word) => {
    const bytes = encodeAST(word);
    const start = word.start;
    const end = word.end;
    const nodePointer = wasmAlloc(bytes.byteLength);
    // eslint-disable-next-line unicorn/no-unsafe-buffer-conversion -- WASM linear memory
    new Uint8Array(memory.buffer).set(bytes, nodePointer);
    const resultPointer = splitBraces(nodePointer, bytes.byteLength);
    wasmFree(nodePointer);
    const { metadata, ast } = readResult(memory, resultPointer, resultLength());
    const result = decodeAST(ast);
    result.start = start;
    result.end = end;
    return { word: result, changed: metadata.changed === true };
};
export const invokeInteractive = (exports, text, options) => {
    const { memory, wasmAlloc, wasmFree, interactive, resultLength } = exports;
    const { filepath = '' } = options;
    // eslint-disable-next-line unicorn/no-top-level-assignment-in-function -- lazy module cache
    encoder ??= new TextEncoder();
    // eslint-disable-next-line unicorn/no-top-level-assignment-in-function -- lazy module cache
    decoder ??= new TextDecoder();
    const textBytes = encoder.encode(text);
    const filePathBytes = encoder.encode(filepath);
    const optionsPointer = writeOptions(exports, options, false);
    const filePathPointer = wasmAlloc(filePathBytes.byteLength);
    // eslint-disable-next-line unicorn/no-unsafe-buffer-conversion -- WASM linear memory
    new Uint8Array(memory.buffer).set(filePathBytes, filePathPointer);
    const textPointer = wasmAlloc(textBytes.byteLength);
    // eslint-disable-next-line unicorn/no-unsafe-buffer-conversion -- WASM linear memory
    new Uint8Array(memory.buffer).set(textBytes, textPointer);
    const resultPointer = interactive(filePathPointer, filePathBytes.byteLength, textPointer, textBytes.byteLength, optionsPointer);
    wasmFree(filePathPointer);
    wasmFree(textPointer);
    wasmFree(optionsPointer);
    const { metadata, ast } = readResult(memory, resultPointer, resultLength());
    const interactiveResult = metadata.interactive;
    return {
        ast: decodeAST(ast),
        incomplete: interactiveResult.incomplete,
        remaining: interactiveResult.remaining,
    };
};
