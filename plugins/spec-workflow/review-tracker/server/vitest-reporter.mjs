import { twinRunner, vitestFlags } from "./test-reports.mjs";

const REPORTER_SOURCE = (report) => `import fs from "node:fs";
const realPath = (file) => { try { return fs.realpathSync(file); } catch { return file; } };
const testsIn = (task) => task.type === "suite" ? task.tasks.flatMap(testsIn) : [task];
export default class {
  #written = false;
  #write(files) {
    if (this.#written) return;
    this.#written = true;
    const tests = files.filter(({ meta }) => !meta?.typecheck).flatMap((file) => testsIn(file)
      .map(({ name, mode, result }) => ({ file: realPath(file.filepath), title: name, state: result?.state ?? mode, hooks: result?.hooks ?? {}, repeats: result?.repeatCount ?? 0 })));
    fs.writeFileSync(${JSON.stringify(report)}, [...tests, { end: true }].map((line) => JSON.stringify(line) + "\\n").join(""));
  }
  onFinished(files = []) { this.#write(files); }
  onTestRunEnd(modules) { this.#write(modules.map(({ task }) => task)); }
}
`;
const NAMES_REPORTER = /(?<![\w-])--reporter(?![\w-])/;

/**
 * The tracker's own Vitest report of a run: which tests of which file ran, how each ended and how far its hooks came. `dir` is an
 * absolute path that is private to the run and needs no quoting in a shell. `cmd` is the command with the reporter added; the caller
 * writes `files` before it runs that, and reads `report` afterwards (`bodyProof` reads its text). The reporter writes one JSON line per
 * test that Vitest ran (a type test is only compiled) and a closing line, from `onTestRunEnd` (Vitest 3 and later) or `onFinished`
 * (Vitest 2), whichever comes first.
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
