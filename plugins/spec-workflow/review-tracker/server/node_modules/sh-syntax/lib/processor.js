import { InputError } from './common.js';
import { invoke, invokeInteractive, invokeSplitBraces, startGoRuntime, } from './internal.js';
import {} from './types.js';
/**
 * Creates an async processor. A function with zero parameters is treated as a source loader; a
 * function with parameters is treated as a `(imports) => WebAssembly.Instance` factory.
 */
export const getProcessor = (getWasm) => {
    const isInstanceFactory = typeof getWasm === 'function' && getWasm.length > 0;
    let wasmModule;
    let runtimePromise;
    let initPromise;
    let ready = false;
    let queue = Promise.resolve();
    const loadModule = async () => {
        const source = typeof getWasm === 'function'
            ? await getWasm()
            : getWasm;
        if ('arrayBuffer' in source) {
            /*
             * compileStreaming is only safe for a real, same-realm Response.
             * Response-like sources and cross-realm responses use arrayBuffer.
             */
            if (typeof WebAssembly.compileStreaming === 'function' &&
                source instanceof Response &&
                source.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ===
                    'application/wasm') {
                return WebAssembly.compileStreaming(source);
            }
            return WebAssembly.compile(await source.arrayBuffer());
        }
        return WebAssembly.compile(source);
    };
    const createRuntime = async () => {
        // oxlint-disable-next-line no-undef -- Go is defined globally by wasm_exec
        const go = new Go();
        const instance = isInstanceFactory
            ? await getWasm(go.importObject)
            : await WebAssembly.instantiate(wasmModule, go.importObject);
        const runtime = startGoRuntime(go, instance);
        /*
         * Do not await the program itself: main blocks in select{} until the Go program exits.
         * Surface an immediate startup rejection while treating a still-running program as ready.
         */
        const startup = Promise.race([runtime.run, new Promise(queueMicrotask)]);
        return { ...runtime, startup };
    };
    const getRuntime = async () => {
        if (!runtimePromise) {
            const create = async () => {
                try {
                    return await createRuntime();
                }
                catch (error) {
                    runtimePromise = undefined;
                    throw error;
                }
            };
            runtimePromise = create();
        }
        try {
            const runtime = await runtimePromise;
            await runtime.startup;
            return runtime;
        }
        catch (error) {
            runtimePromise = undefined;
            throw error;
        }
    };
    const init = () => {
        initPromise ??= (async () => {
            try {
                if (!wasmModule && !isInstanceFactory) {
                    wasmModule = getWasm instanceof WebAssembly.Module ? getWasm : await loadModule();
                }
                await getRuntime();
                ready = true;
            }
            catch (error) {
                initPromise = undefined;
                throw error;
            }
        })();
        return initPromise;
    };
    /* istanbul ignore next -- @preserve */
    const invalidateRuntime = () => {
        runtimePromise = undefined;
    };
    const withRuntime = async (run) => {
        let runtime = await getRuntime();
        /* istanbul ignore if -- @preserve */
        if (runtime.go.exited) {
            invalidateRuntime();
            runtime = await getRuntime();
        }
        try {
            return run(runtime);
        }
        catch (error) {
            /* istanbul ignore next -- @preserve */
            if (error instanceof WebAssembly.RuntimeError || error instanceof RangeError) {
                invalidateRuntime();
            }
            throw error;
        }
    };
    const enqueue = async (run) => {
        const previous = queue;
        let release;
        // eslint-disable-next-line unicorn/prefer-promise-with-resolvers -- Node 18 compatibility
        queue = new Promise(resolve => {
            release = resolve;
        });
        await previous;
        try {
            return await run();
        }
        finally {
            release();
        }
    };
    const processor = (async (textOrAst, options = {}) => {
        if (!ready) {
            await init();
        }
        return enqueue(() => withRuntime(current => invoke(current.exports, textOrAst, options)));
    });
    processor.init = init;
    processor.createInteractiveParser = (options = {}) => {
        let pending = '';
        let incomplete = false;
        let generation = 0;
        return {
            get incomplete() {
                return incomplete;
            },
            write: async (chunk) => {
                if (typeof chunk !== 'string') {
                    throw new InputError('interactive chunks must be strings');
                }
                const writeGeneration = generation;
                return enqueue(async () => {
                    if (!ready) {
                        await init();
                    }
                    return withRuntime(current => {
                        const result = invokeInteractive(current.exports, pending + chunk, options);
                        if (writeGeneration === generation) {
                            pending = result.remaining;
                            incomplete = result.incomplete;
                        }
                        return { ast: result.ast, incomplete: result.incomplete, remaining: result.remaining };
                    });
                });
            },
            reset() {
                generation += 1;
                pending = '';
                incomplete = false;
            },
        };
    };
    processor.splitBraces = async (word) => {
        /* istanbul ignore if -- @preserve */
        if (!ready) {
            await init();
        }
        return enqueue(() => withRuntime(current => invokeSplitBraces(current.exports, word)));
    };
    return processor;
};
