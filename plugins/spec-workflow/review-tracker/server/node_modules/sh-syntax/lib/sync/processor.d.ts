import type { WebAssemblyBaseSource } from '../processor.js';
import type { File, InteractiveParser, PrintableNode, ShInteractiveOptions, ShOptions, ShPrintOptions, SplitBracesResult, Word } from '../types.js';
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
