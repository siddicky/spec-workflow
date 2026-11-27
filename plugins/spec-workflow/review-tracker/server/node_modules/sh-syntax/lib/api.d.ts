import '../vendors/wasm_exec.cjs';
import type { Processor } from './processor.js';
import type { File, PrintableNode, ShOptions, ShPrintOptions } from './types.js';
/** Async API bound to one processor. */
export interface ProcessorAPI {
    parse: (text: string, options?: ShOptions) => Promise<File>;
    print: {
        (text: string, options?: ShOptions): Promise<string>;
        (node: PrintableNode, options?: ShPrintOptions): Promise<string>;
    };
}
/** Binds the async parse/print surface to a processor. */
export declare const createProcessorAPI: (processor: Processor) => ProcessorAPI;
