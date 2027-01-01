import { after, test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { scanEffectSurface } from "../server/effect-surface.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-effect-declarations-");

test("type-only declarations and cfg(test) modules produce no effects", () => {
  const repo = initGitRepo(path.join(env.root, "project"), { "README.md": "# Project\n" });
  const base = repo.head();
  const sources = {
    "alias.ts": "type /* Environment shape */ Config = typeof process.env;\n",
    "interface.ts": "interface /* Clock shape */ Clock {\n now: typeof Date.now;\n}\n",
    "generic.ts": "type Config<T = typeof process.env> = T;\n",
    "inline.rs": '#[cfg(test)]\n/* Fixture tests */\nmod tests {\n use std::fs;\n}\n',
  };
  for (const [file, text] of Object.entries(sources)) writeFileSync(path.join(repo.dir, file), text);
  repo.git("add", "-A");
  repo.git("commit", "-qm", "add erased declarations");

  assert.deepEqual(scanEffectSurface({ repo: repo.dir, base, head: repo.head() }).effects, []);
});
