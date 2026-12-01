// The structured half of the pin wrapper (expect-tests.mjs): a node:test reporter that writes one JSON line per finished test or
// suite, taken straight from the runner's test:pass / test:fail events. Names are written as Node registered them (JSON.stringify
// keeps every character, line separators included), so the wrapper never rebuilds a name from TAP text.
export default async function* expectTestsReporter(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const d = event.data ?? {};
    yield `${JSON.stringify({
      event: event.type,
      name: d.name,
      nesting: d.nesting,
      type: d.details?.type ?? null,
      skip: d.skip ?? false,
      todo: d.todo ?? false,
      // every field of the event, so the wrapper can refuse a status it does not know (such as expectFailure)
      keys: Object.keys(d),
    })}\n`;
  }
  // the end marker: a file without it was cut short and is not trusted
  yield `${JSON.stringify({ event: "end" })}\n`;
}
