import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runDriver } from "../../skills/spec-guard/scripts/replay-driver.mjs";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";

test("AC-4 an absolute path to a declared driver uses its copied file", async (t) => {
  const env = setupTestEnv("replay-absolute-argv-");
  t.after(env.cleanup);
  const repo = initGitRepo(path.join(env.root, "repo"), {
    "conformance/driver.mjs": `import fs from "node:fs";
fs.writeFileSync(new URL("./state.txt", import.meta.url), "replayed\\n");
console.log(JSON.stringify({ run: 1, action: "Init", inputs: {}, state: {} }));
console.log(JSON.stringify({ run: 1, end: true }));
`,
    "conformance/state.txt": "original\n",
  });
  const folder = path.join(repo.dir, "conformance");
  const result = await runDriver({
    repo: repo.dir,
    commit: repo.head(),
    driverFiles: { folder, names: ["driver.mjs", "state.txt"] },
    config: { driver: ["node", path.join(folder, "driver.mjs")], timeout_sec: 10 },
    runs: 1,
  });
  assert.deepEqual(result, {
    runs: [[{ run: 1, action: "Init", inputs: {}, state: {} }]],
  });
  assert.equal(fs.readFileSync(path.join(folder, "state.txt"), "utf8"), "original\n");
});
