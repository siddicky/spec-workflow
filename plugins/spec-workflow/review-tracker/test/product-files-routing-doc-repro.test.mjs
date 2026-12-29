import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { productFilePaths } from "../server/defect-files.mjs";
import { selectWave } from "../server/impl.mjs";

const format = fs.readFileSync(new URL("../../../../docs/plan-format.md", import.meta.url), "utf8");
const steps = format.split("### Steps\n")[1].split("\n### ")[0];
const promisesExclusion = /a file named here also counts as one the step declares, so two tasks that declare it never run in the same wave/i.test(steps);

test("the documented Product files routing guarantee agrees with the wave selector", async (t) => {
  for (const file of ["bin/verify", "bin/verify.pl", "bin/test runner.sh"]) {
    await t.test(file, () => {
      const stepText = `Product files: \`${file}\``;
      assert.deepEqual(productFilePaths(stepText), [file]);
      const tasks = ["T-1", "T-2"].map((id) => ({ id, step_text: stepText }));
      const { picked } = selectWave(tasks, { maxLanes: 2 });
      assert.ok(
        !promisesExclusion || picked.length === 1,
        `The plan format promises exclusion for ${file}, but routing picked ${picked.map(({ task }) => task.id).join(", ")}`,
      );
    });
  }
});
