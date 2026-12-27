import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMutationGuard } from "./helpers/mutation-guard.mjs";
import { setupTestEnv } from "./helpers/env.mjs";
import { takeDigests } from "../../skills/spec-guard/scripts/guard-replay.mjs";
import { addMutation, changesOf, mutationFolder, mutationState } from "../../skills/spec-guard/scripts/mutation-results.mjs";

const env = setupTestEnv("rt-mutation-record-drift-");
after(env.cleanup);

const cases = [
  ["Property.md", "one caller at a time", "one caller"],
  ["Budget.tla", "Amounts == 1..3", "Amounts == 1..2"],
];

test("the mutation line detects a model edit after the recording snapshot", async (t) => {
  for (const [index, [name, before, after]] of cases.entries()) {
    await t.test(name, async () => {
      const { repo, specsDir, slug, id, modelDir, conformanceDir, view, drive } =
        createMutationGuard(path.join(env.root, String(index)));
      const commit = repo.head();
      const digests = takeDigests({ folder: conformanceDir, modelDir, repo: repo.dir, commit });
      const changes = changesOf(modelDir, view).map((change, index) => ({
        ...change, outcome: index === 0 ? "caught" : "not judged",
      }));
      const result = addMutation(mutationFolder(specsDir, slug, id), { commit, digests, changes }, drive(1));
      assert.equal(mutationState({ specsDir, slug, id, digests }).state, "complete");

      const file = path.join(modelDir, name);
      const original = fs.readFileSync(file, "utf8");
      assert.ok(original.includes(before));
      const edited = original.replace(before, after);
      const hook = Symbol.for("spec-guard.record.step");
      const recorder = new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url);
      const argv = process.argv;
      const exitCode = process.exitCode;
      const checker = process.env.TLC_CMD;
      try {
        process.argv = [process.execPath, fileURLToPath(recorder), specsDir, slug, id, modelDir, "--commit", commit];
        process.env.TLC_CMD = "false";
        globalThis[hook] = (step) => {
          if (step === "after-model-snapshot") fs.writeFileSync(file, edited);
        };
        await import(`${recorder.href}?fixture=${index}`);
        assert.equal(process.exitCode, 2);
      } finally {
        delete globalThis[hook];
        if (checker === undefined) delete process.env.TLC_CMD;
        else process.env.TLC_CMD = checker;
        process.argv = argv;
        process.exitCode = exitCode;
      }

      assert.equal(fs.readFileSync(file, "utf8"), edited);
      const section = fs.readFileSync(path.join(specsDir, `${slug}.guards.md`), "utf8");
      const line = section.split("\n").find((line) => line.startsWith("  - mutation: "));
      assert.equal(line, `  - mutation: not run on this version: the model changed since ${result}`);
    });
  }
});
