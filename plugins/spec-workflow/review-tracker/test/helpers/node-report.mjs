// Shared support for the tests that read what Node's own test runner prints: they spawn the installed `node` on a fixture in a
// temp directory, under the spec reporter and under the TAP reporter, and hand checkResult the log of what it printed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const REPORTERS = ["spec", "tap"];

// R-child: the environment of every child process a test starts. A child never inherits an override that could point it at another
// checkout (RT_TRACKER_ROOT, RT_ALLOW_TRACKER_ROOT, RT_TD, RT_IMPL_SEQ_DIR), the property runner's pins (RT_PBT_*), git's own location
// variables (GIT_*), nor the test runner's context (NODE_TEST_CONTEXT). Nor does it inherit the ordinary-suite driver's and run-all.sh's own variables (RT_ORDINARY_DRIVER, RT_LOGS, RT_ONLY, RT_JOBS, RT_KEEP, RT_RUN_ID, RT_NODE_TAP): the driver sets them for its runs, a test child has no use for them. `extra` is added after the scrub.
export const CHILD_ENV_SCRUBBED = /^(?:NODE_TEST_CONTEXT|RT_TD|RT_TRACKER_ROOT|RT_ALLOW_TRACKER_ROOT|RT_TRACKER_COPY_HANDOFF|RT_IMPL_SEQ_DIR|RT_PBT_[A-Z_]+|RT_S01_OUT|RT_ORDINARY_DRIVER|RT_LOGS|RT_ONLY|RT_JOBS|RT_KEEP|RT_RUN_ID|RT_NODE_TAP|GIT_[A-Z_]+)$/;
export function childEnv(extra = {}, source = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(source)) if (!CHILD_ENV_SCRUBBED.test(k)) env[k] = v;
  return { ...env, ...extra };
}

export const esmTest = (title) => `import { test } from "node:test";\ntest(${JSON.stringify(title)}, () => {});\n`;
export const NO_TEST = "// This file registers no tests.\n";

// Writes `fixtures` ({relative path: text}) into a fresh temp directory (removed after the test), runs
// `node --test --test-reporter=<reporter> <args>` there with the child environment scrubbed (childEnv), and returns { log, exit }: the log file
// holding what it printed, and the exit status (which must be 0 unless allowFail is set).
export function nodeReportLog(t, { fixtures, args, reporter, allowFail = false }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-report-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(fixtures)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  const run = spawnSync(process.execPath, ["--test", `--test-reporter=${reporter}`, ...args], { cwd: dir, encoding: "utf8", env: childEnv() });
  if (!allowFail) assert.equal(run.status, 0, `${reporter}: ${run.stdout}${run.stderr}`);
  const log = path.join(dir, "check.log");
  fs.writeFileSync(log, run.stdout);
  return { log, exit: run.status };
}

// R-exec: a declared test counts as having run only when its body reached its last assertion. A body gets `end` and calls it as its last
// statement; one that returns early never calls it, so its test fails and the guard test lists it. `wrap(name, body, { skip })` returns
// the callback to hand to node:test; `problems(skipAllowed)` names every declared test that did not finish (a skipped one is a problem
// unless `skipAllowed(name)` says that skip is expected). Nothing here counts a test that merely started.
export function execGuard() {
  const declared = [];
  const finished = new Set();
  return {
    declared, finished,
    wrap(name, body, { skip = false } = {}) {
      declared.push({ name, skip: Boolean(skip) });
      return async (ctx) => {
        let ended = false;
        await body(ctx, () => { ended = true; });
        if (!ended) throw new Error(`${name}: the body returned before its last statement (it never called end())`);
        finished.add(name);
      };
    },
    problems(skipAllowed = () => false) {
      return declared.filter((d) => (d.skip ? !skipAllowed(d.name) : !finished.has(d.name))).map((d) => d.name);
    },
  };
}

// R-exec counting rule: a test counts as executed only when its body ran. A pass and a fail count; a todo counts only when it has a body
// that ran; a skipped, cancelled or never-registered test, and a todo with no body (`test.todo("x")`), count zero. Node's own report
// prints a todo with a body and a bodyless one identically (`ok N - x # TODO`, one `# todo` count), so a run to be counted starts with
// TODO_BODY_ARGS (`--import helpers/todo-body-marker.mjs`): that preload marks a todo at the test level, by printing `# S01-TODO-BODY-RAN`
// when the todo's body is entered. Every suite and guard that counts executed tests in what a `node --test --test-reporter=tap` child
// printed starts the child with these args and goes through the two functions below.
export const TODO_BODY_MARKER = "S01-TODO-BODY-RAN";
export const TODO_BODY_ARGS = ["--import", new URL("./todo-body-marker.mjs", import.meta.url).href];
// tapCounts reads the (last) summary lines (`# tests 3`, `# pass 2`, ...) of a TAP report and counts the todo-body markers (`todoBody`, never
// more than `todo`); a summary counter the report does not print is NaN, so a report with no summary can never be counted as executed.
export function tapCounts(text) {
  // the LAST matching line, as the base node-tests.sh read it (`tail -1`): a fixture that prints `# pass 7` at module level, before the
  // real summary, must not be counted
  const n = (k) => Number([...String(text).matchAll(new RegExp(`^# ${k} (\\d+)\\s*$`, "gm"))].at(-1)?.[1] ?? NaN);
  const marks = String(text).match(new RegExp(`^\\s*# ${TODO_BODY_MARKER}\\s*$`, "gm"))?.length ?? 0;
  const todo = n("todo");
  return { tests: n("tests"), pass: n("pass"), fail: n("fail"), skipped: n("skipped"), todo, todoBody: Math.min(marks, todo) };
}
export const executedCount = (counts) => counts.pass + counts.fail + (counts.todoBody ?? 0);
