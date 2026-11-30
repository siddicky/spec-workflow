import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

const shard = fileURLToPath(new URL("./node-tests.sh", import.meta.url));

test("the Node shard gives a bodyless todo zero execution credit", (ctx) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "s01-shard-bodyless-"));
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(dir, "bodyless.test.mjs"),
    'import { test } from "node:test";\ntest.todo("bodyless");\n',
  );

  const run = spawnSync("zsh", [shard], {
    env: childEnv({ RT_TD: dir }),
    encoding: "utf8",
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^ok 1 - bodyless # TODO/m);
  assert.equal(run.stdout.trim().split("\n").at(-1), "0 passed, 0 failed");
});
