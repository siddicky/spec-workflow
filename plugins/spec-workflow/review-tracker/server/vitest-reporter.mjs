import { twinRunner, vitestFlags } from "./test-reports.mjs";

const REPORTER_SOURCE = (report) => `import fs from "node:fs";
import { fileURLToPath } from "node:url";
const realPath = (file) => { try { return fs.realpathSync(file.startsWith("file:") ? fileURLToPath(file) : file); } catch { return file; } };
const testsIn = (tasks, suites) => tasks.flatMap((task) => task.type === "suite" ? testsIn(task.tasks, [...suites, task.name]) : [{ task, suites }]);
const FRAME = /^\\s*at (?:.*?\\((.+):(\\d+):(\\d+)\\)|(?:async )?(.+):(\\d+):(\\d+))$/;
const afterMessage = (message, stack) => stack.includes(message) ? stack.slice(stack.indexOf(message) + message.length) : stack;
const framesOf = ({ message, stack }) => afterMessage(String(message ?? ""), String(stack ?? "")).split("\\n")
  .map((line) => FRAME.exec(line)?.slice(1).filter((part) => part !== undefined))
  .filter((frame) => frame && !/^node:|[\\\\/]node_modules[\\\\/]/.test(frame[0]))
  .map(([path, line, column]) => ({ path: realPath(path), line: Number(line), column: Number(column) }));
export default class {
  #written = false;
  #write(files) {
    if (this.#written) return;
    this.#written = true;
    const tests = files.filter(({ meta }) => !meta?.typecheck).flatMap((file) => testsIn(file.tasks, []).map(({ task: { name, mode, fails, result }, suites }) => ({
      file: realPath(file.filepath), title: name, suites, state: result?.state ?? mode, hooks: result?.hooks ?? {}, fails: Boolean(fails),
      errors: (result?.errors ?? []).map((error) => ({ message: String(error.message ?? "").split("\\n")[0], frames: framesOf(error) })),
    })));
    fs.writeFileSync(${JSON.stringify(report)}, [...tests, { end: true }].map((line) => JSON.stringify(line) + "\\n").join(""));
  }
  onFinished(files = []) { this.#write(files); }
  onTestRunEnd(modules) { this.#write(modules.map(({ task }) => task)); }
}
`;
const NAMES_REPORTER = /(?<![\w-])--reporter(?![\w-])/;

/**
 * The tracker's own Vitest report of a run: which tests of which file and which suites ran, how each ended, how far its hooks came, whether it is
 * marked as an expected failure (`fails`), and the message and stack frames of its errors. `dir` is an
 * absolute path that is private to the run and needs no quoting in a shell. `cmd` is the command with the reporter added; the caller
 * writes `files` before it runs that, and reads `report` afterwards (`bodyProof` reads its text). The reporter writes one JSON line per
 * test that Vitest ran (a type test is only compiled) and a closing line, from `onTestRunEnd` (Vitest 3 and later) or `onFinished`
 * (Vitest 2), whichever comes first. An error's `stack` has the lines and columns of the source, also of TypeScript, in Vitest 2 to 5;
 * its `stacks` is only filled from Vitest 4 on.
 * Null when the command does not start Vitest itself or has no place for flags.
 * @returns {{cmd: string, report: string, files: {path: string, source: string}[]} | null}
 */
export function vitestReportFlags(cmd, dir) {
  if (twinRunner(cmd)?.flags !== vitestFlags) return null;
  const reporter = `${dir}/vitest-reporter.mjs`;
  const report = `${dir}/vitest.jsonl`;
  const flags = [...(NAMES_REPORTER.test(cmd) ? [] : ["--reporter=default"]), `--reporter=${reporter}`];
  return { cmd: [cmd.trimEnd(), ...flags].join(" "), report, files: [{ path: reporter, source: REPORTER_SOURCE(report) }] };
}
