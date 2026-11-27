import type { Node } from './types.js';
/** Called when entering a node. Return `false` to skip its children. */
export type WalkEnter = (node: Node, parent: Node | null, prop: string | null, index: number | null) => boolean | void;
/**
 * Called after a node's children, or immediately after `enter` skipped them. Return `false` to stop
 * the walk.
 */
export type WalkExit = (node: Node, parent: Node | null, prop: string | null, index: number | null) => boolean | void;
/** Visitor object form; `exit` is required. */
export interface WalkVisitors {
    enter?: WalkEnter;
    exit: WalkExit;
}
/**
 * Walks the syntax tree in depth-first order.
 *
 * A function visitor is treated as `enter`. An object visitor may provide `enter` and must provide
 * `exit`. `enter` runs before children; `exit` runs after them. Returning `false` from `enter`
 * skips that node's children but still calls `exit`; returning `false` from `exit` stops the walk.
 *
 * `parent` is null at the root. `prop` is the key in the nearest enclosing object (which may be a
 * non-node wrapper), and `index` is its array index; both are null when absent.
 *
 * Traversal is not a snapshot of the whole tree: a container's object entries are captured when the
 * walk reaches that container, after its `enter` callback. Edits made before then are seen, but
 * replacing a property after its container was captured does not affect that walk. Mutating arrays
 * while they are being walked is unspecified; collect structural edits and apply them after the
 * walk.
 */
export declare function walk(value: unknown, enter: WalkEnter): void;
export declare function walk(value: unknown, visitors: WalkVisitors): void;
/** Reports whether an error was caused by incomplete shell source. */
export declare const isIncomplete: (error: unknown) => boolean;
