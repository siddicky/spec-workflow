import { after, test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { scanEffectSurface } from "../server/effect-surface.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-effect-changed-trivia-");

test("comment-only edits inside multiline capability expressions are quiet", () => {
  const sources = {
    "request.mjs": "export const result = await fetch\n  // old explanation\n  (url);\n",
    "config.ts": "export const config = process\n  // old explanation\n  .env;\n",
  };
  const repo = initGitRepo(path.join(env.root, "project"), sources);
  const base = repo.head();

  for (const [file, text] of Object.entries(sources)) {
    writeFileSync(path.join(repo.dir, file), text.replace("old explanation", "new explanation"));
  }
  repo.git("add", "-A");
  repo.git("commit", "-qm", "clarify comments");

  assert.deepEqual(scanEffectSurface({ repo: repo.dir, base, head: repo.head() }).effects, []);
});
