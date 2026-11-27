export function walk(value, enterOrVisitors) {
    const isEnter = typeof enterOrVisitors === 'function';
    const enter = isEnter ? enterOrVisitors : enterOrVisitors.enter;
    const exit = isEnter ? null : enterOrVisitors.exit;
    const visitEntries = (container, parent) => {
        for (const [key, entry] of Object.entries(container)) {
            if (visit(entry, parent, key, null)) {
                return true;
            }
        }
        return false;
    };
    const visit = (child, parent, prop, index) => {
        if (Array.isArray(child)) {
            let i = 0;
            for (const item of child) {
                if (visit(item, parent, prop, i)) {
                    return true;
                }
                i += 1;
            }
            return false;
        }
        if (child == null || typeof child !== 'object') {
            return false;
        }
        if (typeof child.type !== 'string') {
            return visitEntries(child, parent);
        }
        const node = child;
        if (enter?.(node, parent, prop, index) !== false && visitEntries(node, node)) {
            return true;
        }
        return exit?.(node, parent, prop, index) === false;
    };
    visit(value, null, null, null);
}
/** Reports whether an error was caused by incomplete shell source. */
export const isIncomplete = (error) => Boolean(error?.incomplete);
