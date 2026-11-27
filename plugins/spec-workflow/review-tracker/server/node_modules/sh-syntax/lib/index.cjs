Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
const require_internal = require("./internal-XxXM9y_8.cjs");
let node_fs_promises = require("node:fs/promises");
node_fs_promises = require_internal.__toESM(node_fs_promises, 1);
let node_path = require("node:path");
node_path = require_internal.__toESM(node_path, 1);
let node_url = require("node:url");
require("../vendors/wasm_exec.cjs");
// src/api.ts
/** Binds the async parse/print surface to a processor. */
const createProcessorAPI = (processor) => ({
	parse: (text, options) => processor(text, options),
	print: (textOrAst, options) => {
		if (typeof textOrAst === "string") return processor(textOrAst, {
			...options,
			print: true
		});
		return processor(textOrAst, options);
	}
});
// src/processor.ts
/**
* Creates an async processor. A function with zero parameters is treated as a source loader; a
* function with parameters is treated as a `(imports) => WebAssembly.Instance` factory.
*/
const getProcessor = (getWasm) => {
	const isInstanceFactory = typeof getWasm === "function" && getWasm.length > 0;
	let wasmModule;
	let runtimePromise;
	let initPromise;
	let ready = false;
	let queue = Promise.resolve();
	const loadModule = async () => {
		const source = typeof getWasm === "function" ? await getWasm() : getWasm;
		if ("arrayBuffer" in source) {
			if (typeof WebAssembly.compileStreaming === "function" && source instanceof Response && source.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() === "application/wasm") return WebAssembly.compileStreaming(source);
			return WebAssembly.compile(await source.arrayBuffer());
		}
		return WebAssembly.compile(source);
	};
	const createRuntime = async () => {
		const go = new Go();
		const instance = isInstanceFactory ? await getWasm(go.importObject) : await WebAssembly.instantiate(wasmModule, go.importObject);
		const runtime = require_internal.startGoRuntime(go, instance);
		const startup = Promise.race([runtime.run, new Promise(queueMicrotask)]);
		return {
			...runtime,
			startup
		};
	};
	const getRuntime = async () => {
		if (!runtimePromise) {
			const create = async () => {
				try {
					return await createRuntime();
				} catch (error) {
					runtimePromise = void 0;
					throw error;
				}
			};
			runtimePromise = create();
		}
		try {
			const runtime = await runtimePromise;
			await runtime.startup;
			return runtime;
		} catch (error) {
			runtimePromise = void 0;
			throw error;
		}
	};
	const init = () => {
		initPromise ??= (async () => {
			try {
				if (!wasmModule && !isInstanceFactory) wasmModule = getWasm instanceof WebAssembly.Module ? getWasm : await loadModule();
				await getRuntime();
				ready = true;
			} catch (error) {
				initPromise = void 0;
				throw error;
			}
		})();
		return initPromise;
	};
	/* istanbul ignore next -- @preserve */
	const invalidateRuntime = () => {
		runtimePromise = void 0;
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
		} catch (error) {
			/* istanbul ignore next -- @preserve */
			if (error instanceof WebAssembly.RuntimeError || error instanceof RangeError) invalidateRuntime();
			throw error;
		}
	};
	const enqueue = async (run) => {
		const previous = queue;
		let release;
		queue = new Promise((resolve) => {
			release = resolve;
		});
		await previous;
		try {
			return await run();
		} finally {
			release();
		}
	};
	const processor = (async (textOrAst, options = {}) => {
		if (!ready) await init();
		return enqueue(() => withRuntime((current) => require_internal.invoke(current.exports, textOrAst, options)));
	});
	processor.init = init;
	processor.createInteractiveParser = (options = {}) => {
		let pending = "";
		let incomplete = false;
		let generation = 0;
		return {
			get incomplete() {
				return incomplete;
			},
			write: async (chunk) => {
				if (typeof chunk !== "string") throw new require_internal.InputError("interactive chunks must be strings");
				const writeGeneration = generation;
				return enqueue(async () => {
					if (!ready) await init();
					return withRuntime((current) => {
						const result = require_internal.invokeInteractive(current.exports, pending + chunk, options);
						if (writeGeneration === generation) {
							pending = result.remaining;
							incomplete = result.incomplete;
						}
						return {
							ast: result.ast,
							incomplete: result.incomplete,
							remaining: result.remaining
						};
					});
				});
			},
			reset() {
				generation += 1;
				pending = "";
				incomplete = false;
			}
		};
	};
	processor.splitBraces = async (word) => {
		/* istanbul ignore if -- @preserve */
		if (!ready) await init();
		return enqueue(() => withRuntime((current) => require_internal.invokeSplitBraces(current.exports, word)));
	};
	return processor;
};
// src/index.ts
const importMetaUrl = require("url").pathToFileURL(__filename).href;
/* istanbul ignore next -- @preserve */
const moduleDir = importMetaUrl ? node_path.default.dirname((0, node_url.fileURLToPath)(importMetaUrl)) : __dirname;
const processor = getProcessor(() => node_fs_promises.default.readFile(node_path.default.resolve(moduleDir, "../main.wasm")));
const { init } = processor;
const { parse, print } = createProcessorAPI(processor);
const { splitBraces, createInteractiveParser } = processor;
exports.BinAritOperator = require_internal.BinAritOperator;
exports.BinCmdOperator = require_internal.BinCmdOperator;
exports.BinTestOperator = require_internal.BinTestOperator;
exports.CaseOperator = require_internal.CaseOperator;
exports.ErrorCode = require_internal.ErrorCode;
exports.GlobOperator = require_internal.GlobOperator;
exports.InputError = require_internal.InputError;
exports.LangVariant = require_internal.LangVariant;
exports.ParExpOperator = require_internal.ParExpOperator;
exports.ParNamesOperator = require_internal.ParNamesOperator;
exports.ParseError = require_internal.ParseError;
exports.ProcOperator = require_internal.ProcOperator;
exports.RedirOperator = require_internal.RedirOperator;
exports.ShSyntaxError = require_internal.ShSyntaxError;
exports.UnAritOperator = require_internal.UnAritOperator;
exports.UnTestOperator = require_internal.UnTestOperator;
exports.createInteractiveParser = createInteractiveParser;
exports.createSourceIndex = require_internal.createSourceIndex;
exports.getProcessor = getProcessor;
exports.init = init;
exports.isIncomplete = require_internal.isIncomplete;
exports.parse = parse;
exports.print = print;
exports.processor = processor;
exports.splitBraces = splitBraces;
exports.walk = require_internal.walk;
