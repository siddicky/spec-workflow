import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createMutationGuard } from "./helpers/mutation-guard.mjs";
import { setupTestEnv } from "./helpers/env.mjs";
import { mutationsOf } from "../server/mutation-rules.mjs";
import { judgeChange } from "../../skills/spec-guard/scripts/mutation-judge.mjs";

test("generated witness inputs leave a linked source model unchanged", async (t) => {
  const env = setupTestEnv("rt-mutation-copy-isolation-");
  t.after(env.cleanup);

  for (const alias of ["Witness.cfg", "TlcWitnessCheck.tla"]) {
    await t.test(alias, () => {
      const { modelDir, view } = createMutationGuard(path.join(env.root, alias));
      const file = "Budget.tla";
      const target = path.join(modelDir, file);
      const before = fs.readFileSync(target);
      const mutation = mutationsOf(before.toString("utf8"), "tla").find(({ before, after }) =>
        before.includes("Level == IF left <= 1") && after.includes("Level == IF left < 1"));
      assert.ok(mutation);
      fs.symlinkSync(file, path.join(modelDir, alias));

      try {
        judgeChange({ modelDir, view, runs: [], change: { file, ...mutation }, limitSec: 15 });
      } catch (error) {
        assert.match(String(error), /symlink|symbolic link|not a regular file/i);
      } finally {
        assert.deepEqual(fs.readFileSync(target), before, `${alias} changed the live model`);
      }
    });
  }
});
