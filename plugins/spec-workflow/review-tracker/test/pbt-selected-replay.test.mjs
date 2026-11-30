import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

test("P-6.8 a selected known-issue replay completes without unrelated failures", () => {
  const suite = fileURLToPath(new URL("./zero-test-property.test.mjs", import.meta.url));
  const args = ["--test", "--test-reporter=tap", suite];
  const run = (env) => spawnSync(process.execPath, args, {
    env: childEnv(env),
    encoding: "utf8",
    timeout: 30000,
  });
  const records = (result) => [...result.stdout.matchAll(
    /^# PBT-REPLAY (\{.*\})$/gm,
  )].map((match) => JSON.parse(match[1]));

  const initial = run();
  assert.ifError(initial.error);
  assert.equal(initial.status, 0, initial.stdout + initial.stderr);
  const saved = records(initial).find(
    ({ property }) => property === "P1-ordinary-skipped (known issue)",
  );
  assert.ok(saved?.path, "the expected todo printed a saved counterexample");

  const replay = run({
    RT_PBT_PROPERTY: saved.property,
    RT_PBT_SEED: String(saved.seed),
    RT_PBT_PATH: saved.path,
    RT_PBT_NO_SHRINK: "1",
  });
  assert.ifError(replay.error);
  assert.equal(replay.status, 0, replay.stdout + replay.stderr);
  assert.deepEqual(
    records(replay).map(({ property, counterexample }) => ({ property, counterexample })),
    [{ property: saved.property, counterexample: saved.counterexample }],
  );
});
