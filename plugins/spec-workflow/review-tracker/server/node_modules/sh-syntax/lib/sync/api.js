// oxlint-disable-next-line import/no-unassigned-import -- wasm_exec registers the Go runtime
import '../../vendors/wasm_exec.cjs';
/** Binds the synchronous parse/print surface to a sync processor. */
export const createProcessorAPI = (processor) => ({
    parse: (text, options) => processor(text, options),
    print: (textOrAst, options) => {
        if (typeof textOrAst === 'string') {
            return processor(textOrAst, {
                ...options,
                print: true,
            });
        }
        return processor(textOrAst, options);
    },
});
