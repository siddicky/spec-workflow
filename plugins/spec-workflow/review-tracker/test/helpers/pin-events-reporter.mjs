// A node:test reporter for require-pins.mjs: one JSON line per finished test, with the fields the gate needs and
// nothing parsed out of text. `file` and `name` are the raw strings the runner holds, so no character in a path matters.
export default async function* pinEvents(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { file, name, nesting, skip, todo, details } = event.data;
    // suite: a describe() block. Its pass says nothing about the tests inside it, so it never credits a pin.
    yield `${JSON.stringify({ type: event.type, file, name, nesting, skip: skip ?? false, todo: todo ?? false, suite: details?.type === "suite" })}\n`;
  }
}
