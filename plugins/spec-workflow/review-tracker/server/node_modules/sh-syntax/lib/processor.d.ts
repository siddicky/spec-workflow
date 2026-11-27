import { type File, type PrintableNode, type ShInteractiveOptions, type ShOptions, type ShPrintOptions, type SplitBracesResult, type AsyncInteractiveParser, type Word } from './types.js';
export type WebAssemblyBaseSource = Buffer | BufferSource;
export type WebAssemblySource = WebAssemblyBaseSource | {
    headers?: {
        get(name: string): string | null;
    };
    arrayBuffer(): Promise<ArrayBuffer>;
};
export type GetWebAssemblySource = () => Promise<WebAssemblySource> | WebAssemblySource;
export type GetWebAssembly = WebAssemblyBaseSource | WebAssembly.Module | GetWebAssemblySource | GetWebAssemblyInstance;
export type GetWebAssemblyInstance = (imports: WebAssembly.Imports) => Promise<WebAssembly.Instance> | WebAssembly.Instance;
/** A parser bound to one WASM runtime. */
export interface Processor {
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
export declare const getProcessor: (getWasm: GetWebAssembly) => Processor;
