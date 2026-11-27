import '../../vendors/wasm_exec.cjs';
import type { File, PrintableNode, ShOptions, ShPrintOptions } from '../types.js';
import type { Processor } from './processor.js';
/** Synchronous API bound to one sync processor. */
export interface ProcessorAPI {
    parse: (text: string, options?: ShOptions) => File;
    print: {
        (text: string, options?: ShOptions): string;
        (node: PrintableNode, options?: ShPrintOptions): string;
    };
}
/** Binds the synchronous parse/print surface to a sync processor. */
export declare const createProcessorAPI: (processor: Processor) => ProcessorAPI;
