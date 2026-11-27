import './shim.js';
export declare const processor: import("./processor.js").Processor;
export declare const init: () => Promise<void>;
export declare const parse: (text: string, options?: import("./types.ts").ShOptions) => Promise<import("./ast-types.ts").File>, print: {
    (text: string, options?: import("./types.ts").ShOptions): Promise<string>;
    (node: import("./types.ts").PrintableNode, options?: import("./types.ts").ShPrintOptions): Promise<string>;
};
export declare const splitBraces: (word: import("./ast-types.ts").Word) => Promise<import("./types.ts").SplitBracesResult>, createInteractiveParser: (options?: import("./types.ts").ShInteractiveOptions) => import("./types.ts").AsyncInteractiveParser;
export * from './common.js';
export * from './processor.js';
