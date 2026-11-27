import { InputError } from '../common.js';
import { invoke, invokeInteractive, invokeSplitBraces, startGoRuntime, } from '../internal.js';
/**
 * Creates a synchronous processor from WASM bytes, a synchronous loader, or a compiled module.
 *
 * The Go runtime is created once and reused. Standard Go WASM uses the normal Go GC, so the
 * instance can serve repeated synchronous calls.
 */
export const getProcessor = (getWasm) => {
    const source = typeof getWasm === 'function' ? getWasm() : getWasm;
    const module = source instanceof WebAssembly.Module ? source : new WebAssembly.Module(source);
    const createRuntime = () => {
        // oxlint-disable-next-line no-undef -- Go is defined globally by wasm_exec
        const go = new Go();
        const instance = new WebAssembly.Instance(module, go.importObject);
        const runtime = startGoRuntime(go, instance);
        /*
         * Do not await the program itself: main blocks in select{} until the Go program exits.
         * Startup rejections are stored and rethrown on the next call.
         */
        void runtime.run.catch((error) => {
            runtime.failure = { error };
        });
        return runtime;
    };
    let runtime = createRuntime();
    const withRuntime = (run) => {
        /* istanbul ignore if -- @preserve */
        if (runtime.failure) {
            throw runtime.failure.error;
        }
        /* istanbul ignore if -- @preserve */
        if (runtime.go.exited) {
            runtime = createRuntime();
        }
        return run(runtime);
    };
    function processor(textOrAst, options) {
        return withRuntime(current => invoke(current.exports, textOrAst, options));
    }
    processor.createInteractiveParser = (options = {}) => {
        let pending = '';
        let incomplete = false;
        return {
            get incomplete() {
                return incomplete;
            },
            write(chunk) {
                if (typeof chunk !== 'string') {
                    throw new InputError('interactive chunks must be strings');
                }
                return withRuntime(current => {
                    const result = invokeInteractive(current.exports, pending + chunk, options);
                    pending = result.remaining;
                    incomplete = result.incomplete;
                    return { ast: result.ast, incomplete, remaining: result.remaining };
                });
            },
            reset() {
                pending = '';
                incomplete = false;
            },
        };
    };
    processor.splitBraces = (word) => withRuntime(current => invokeSplitBraces(current.exports, word));
    return processor;
};
