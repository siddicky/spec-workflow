import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setupTestEnv } from "./helpers/env.mjs";
import { sessionState } from "../companions/_shared/companion-core.mjs";
import { askCodex } from "../../skills/spec-guard/scripts/mutation-review.mjs";

test("a guard review preserves the repo's previous resumable task", async (t) => {
  const fixture = setupTestEnv("rt-guard-review-resume-");
  t.after(fixture.cleanup);

  const repo = fixture.root;
  const previousTask = "00000000-0000-4000-8000-000000000001";
  const reviewTask = "00000000-0000-4000-8000-000000000002";
  const sessions = sessionState(fixture.stateDir);
  sessions.write(repo, previousTask, { subcommand: "task", cwd: repo });

  const codex = path.join(fixture.root, "codex");
  fs.writeFileSync(codex, `#!${process.execPath}
const command = process.argv[2];
if (command === "sandbox") process.exit(0);
if (command !== "exec") process.exit(2);
console.log(JSON.stringify({ type: "thread.started", thread_id: ${JSON.stringify(reviewTask)} }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "stand-in answer" } }));
`, { mode: 0o755 });

  for (const [name, value] of Object.entries({
    CODEX_BIN: codex,
    CODEX_PLUGIN_STATE_DIR: fixture.stateDir,
  })) {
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
    repo,
  });

  assert.deepEqual(result, { answer: "stand-in answer" });
  assert.equal(sessions.read(repo), previousTask);
});
