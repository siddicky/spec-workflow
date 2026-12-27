import assert from "node:assert/strict";
import { test } from "node:test";
import { askCodex } from "../../skills/spec-guard/scripts/mutation-review.mjs";

test("the reviewer cannot fall back to full access after preflight", async (t) => {
  const standIn = `
const command = process.argv[1]?.split("/").at(-1);
if (command === "sandbox") {
  process.exit(process.ppid === Number(process.env.MUTATION_TEST_PARENT) ? 0 : 1);
}
if (command === "exec") {
  const fullAccess = process.argv.some((arg) => arg.includes("danger-full-access"));
  const text = fullAccess ? "stand-in observed full access" : "stand-in observed read-only";
  const event = { type: "item.completed", item: { type: "agent_message", text } };
  await new Promise((done) => process.stdout.write(JSON.stringify(event) + "\\n", done));
  process.exit(0);
}
`;
  const overrides = {
    CODEX_BIN: process.execPath,
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(standIn)}`,
    MUTATION_TEST_PARENT: String(process.pid),
  };
  for (const [name, value] of Object.entries(overrides)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    process.env[name] = value;
  }

  const result = await askCodex({
    prompt: "Review the fixture.",
    model: "gpt-6.2-sol",
    effort: "high",
    repo: process.cwd(),
  });

  assert.notEqual(result.answer, "stand-in observed full access");
});
