import type { File, PrintableNode } from './types.js';
/** Encodes the current JS AST as the compact binary wire. */
export declare const encodeAST: (ast: PrintableNode) => Uint8Array;
/** Decodes a binary AST payload into plain JS objects. */
export declare const decodeAST: (bytes: Uint8Array) => File;
