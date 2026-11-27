import '../shim.js';
export declare const processor: import("./processor.js").Processor;
export declare const parse: (text: string, options?: import("../types.ts").ShOptions) => import("../ast-types.ts").File, print: {
    (text: string, options?: import("../types.ts").ShOptions): string;
    (node: import("../types.ts").PrintableNode, options?: import("../types.ts").ShPrintOptions): string;
};
export declare const splitBraces: (word: import("../ast-types.ts").Word) => import("../types.ts").SplitBracesResult, createInteractiveParser: (options?: import("../types.ts").ShInteractiveOptions) => import("../types.ts").InteractiveParser;
export * from '../common.js';
export * from './processor.js';
