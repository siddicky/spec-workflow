import { resolve } from "node:path";
// The event reporter of the pin runner (routing-pins.mjs, IC-6). `node --test --test-reporter=<this file>` hands it Node's own
// event stream; it writes one JSON line per test:pass, test:fail and test:summary event and nothing else. It never reads
// test:stdout or test:stderr, so what a test prints is not a result.
//
//   {"e":"pass"|"fail","name","nesting","skip","todo"}   one per test:pass / test:fail
//   {"e":"summary","file","counts":{tests,suites,passed,failed,cancelled,skipped,todo}}   one per test:summary (Node's own field names)
//
// Node counts a test file whose process exits non-zero as one failed test of its own (a file-level test:fail whose error carries
// `exitCode`), even when every test in the file passed. That is the exit status, which IC-6 rule 1 reads separately, not a failed
// test, so the terminal summary's `failed` leaves those file-level entries out: rule 2 then reads only tests that failed.
// Likewise Node reports a file that registered no test at all as one passing test named after the file; it is not a test the file
// ran, so it is left out and the summary's `tests` stays 0 (IC-7: "tests at least 1").
const flag = (v) => v !== undefined && v !== null && v !== false;

export default async function* reporter(source) {
  let exitStatusFailures = 0;
  let emptyFilePasses = 0;
  for await (const { type, data } of source) {
    if (type === "test:fail" && data.nesting === 0 && Number.isInteger(data.details?.error?.exitCode) && data.details.error.failureType === "testCodeFailure") {
      exitStatusFailures++;
      continue;
    }
    if (type === "test:pass" && data.nesting === 0 && typeof data.file === "string" && resolve(String(data.name)) === data.file) {
      emptyFilePasses++;
      continue;
    }
    if (type === "test:pass" || type === "test:fail") {
      yield `${JSON.stringify({
        e: type === "test:pass" ? "pass" : "fail",
        name: String(data.name),
        nesting: data.nesting,
        skip: flag(data.skip),
        todo: flag(data.todo),
      })}\n`;
    } else if (type === "test:summary") {
      const c = data.counts ?? {};
      yield `${JSON.stringify({
        e: "summary",
        file: data.file ?? null,
        counts: { tests: c.tests - (data.file ? 0 : exitStatusFailures + emptyFilePasses), suites: c.suites, passed: c.passed - (data.file ? 0 : emptyFilePasses), failed: c.failed - (data.file ? 0 : exitStatusFailures), cancelled: c.cancelled, skipped: c.skipped, todo: c.todo },
      })}\n`;
    }
  }
}
