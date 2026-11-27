import { type File, type PrintableNode, type ShPrintOptions, type SplitBracesResult, type Word } from './types.js';
export interface InternalOptions extends ShPrintOptions {
    print?: boolean;
}
export interface ProcessExports {
    memory: WebAssembly.Memory;
    mem?: WebAssembly.Memory;
    wasmAlloc: (size: number) => number;
    wasmFree: (pointer: number) => void;
    process: (filePathPointer: number, filePathLength: number, textPointer: number, textLength: number, optionsPointer: number) => number;
    printNode: (nodePointer: number, nodeLength: number, optionsPointer: number) => number;
    splitBraces: (nodePointer: number, nodeLength: number) => number;
    interactive: (filePathPointer: number, filePathLength: number, textPointer: number, textLength: number, optionsPointer: number) => number;
    resultLength: () => number;
}
export interface GoRuntime {
    go: Go;
    exports: ProcessExports;
    run: Promise<void>;
}
export declare const startGoRuntime: (go: Go, instance: WebAssembly.Instance) => GoRuntime;
export declare const invoke: (exports: ProcessExports, textOrAst: PrintableNode | string, options?: InternalOptions) => File | string;
export declare const invokeSplitBraces: ({ memory, wasmAlloc, wasmFree, splitBraces, resultLength }: ProcessExports, word: Word) => SplitBracesResult;
export interface InvokeInteractiveResult {
    ast: File;
    incomplete: boolean;
    remaining: string;
}
export declare const invokeInteractive: (exports: ProcessExports, text: string, options: InternalOptions) => InvokeInteractiveResult;
