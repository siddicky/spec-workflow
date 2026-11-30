// R-exec: Node's own report prints a todo whose body ran and a bodyless `test.todo("x")` identically (`ok N - x # TODO`, `# todo N`), so
// the report alone cannot tell them apart. This preload (`node --import <this file> --test ...`) marks a todo at the test level: the
// moment a todo test's body is entered it prints the diagnostic `# S01-TODO-BODY-RAN`, which tapCounts (helpers/node-report.mjs) counts.
// A bodyless todo has no body to enter, so it prints no marker and counts zero. It wraps test/it (the `{ todo }` option) and their `.todo`.
import { createRequire, syncBuiltinESMExports } from "node:module";

export const TODO_BODY_MARKER = "S01-TODO-BODY-RAN";
const nodeTest = createRequire(import.meta.url)("node:test");

// the callback handed to node:test in place of `fn`: same arity (callback-style bodies keep their `done`), marker first
const marked = (fn) => {
  if (typeof fn !== "function") return fn;
  const mark = (ctx) => { try { ctx.diagnostic(TODO_BODY_MARKER); } catch { /* a context without diagnostic: nothing to print */ } };
  return fn.length >= 2
    ? function (ctx, done) { mark(ctx); return fn.call(this, ctx, done); }
    : function (ctx) { mark(ctx); return fn.call(this, ctx); };
};
// (name?, options?, fn?) as node:test reads them; `isTodo` says whether the call declares a todo
const markArgs = (args, isTodo) => {
  const i = args.findIndex((a) => typeof a === "function");
  const opts = args.find((a) => a && typeof a === "object");
  if (i < 0 || !(isTodo || (opts && opts.todo))) return args;
  const out = args.slice();
  out[i] = marked(args[i]);
  return out;
};

const originals = { test: nodeTest.test, it: nodeTest.it };
for (const key of ["test", "it"]) {
  const orig = originals[key];
  const wrapper = function (...args) { return orig.apply(this, markArgs(args, false)); };
  Object.setPrototypeOf(wrapper, orig);
  wrapper.todo = function (...args) { return orig.todo.apply(this, markArgs(args, true)); };
  nodeTest[key] = wrapper;
}
syncBuiltinESMExports();
