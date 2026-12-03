// The event reporter of the pin runner (routing-pins.mjs, IC-6). `node --test --test-reporter=<this file>` hands it Node's own
// event stream; it writes one JSON line per test:pass, test:fail and test:summary event and nothing else. It never reads
// test:stdout or test:stderr, so what a test prints is not a result.
//
//   {"e":"pass"|"fail","name","nesting","skip","todo"}   one per test:pass / test:fail
//   {"e":"summary","file","counts":{tests,suites,passed,failed,cancelled,skipped,todo}}   one per test:summary (Node's own field names)
const flag = (v) => v !== undefined && v !== null && v !== false;

export default async function* reporter(source) {
  for await (const { type, data } of source) {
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
        counts: { tests: c.tests, suites: c.suites, passed: c.passed, failed: c.failed, cancelled: c.cancelled, skipped: c.skipped, todo: c.todo },
      })}\n`;
    }
  }
}
