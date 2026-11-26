import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan, STEP_CLIP, tamperFailures } from "../server/impl.mjs";

test("a merge-conflict repair keeps a clipped read-only citation out of its tamper exemption", () => {
  const file = "fixtures/golden.json";
  const title = "Change loader.";
  const header = "   Builds on:";
  const first = "   - `lib/input.txt`";
  const prefix = [title, "   ", header, first].join("\n");
  const padding = "   " + "x".repeat(STEP_CLIP - prefix.length + 5);
  const plan = [
    "## Steps", "", `1. ${title}`, padding, header, first,
    `   - \`${file}\``, "   Files: `src/loader.mjs`", "",
    "## AC trace table", "",
    "| AC | Delivering step | Verified by |", "|---|---|---|",
    "| AC-1 | 1 | `node --version` |", "",
    "## Protected paths", "", "- `fixtures/**` golden outputs",
  ].join("\n");
  const { tasks, problems, protectedPaths } = parsePlan(
    plan, process.env.PATH, process.cwd(),
  );
  assert.deepEqual(problems, []);
  const original = tasks[0];
  assert.deepEqual(original.builds_on, ["lib/input.txt", file]);

  // Match the task shape produced by record_wave_merge for a conflict.
  const repair = {
    source: "merge-conflict",
    step_text: `Merging branch topic (${original.id}) into the integration branch conflicted in: src/loader.mjs.\n\nOriginal task:\n${original.step_text}`,
  };
  const result = { changed_files: [{ path: file, status: "M" }] };
  const failures = (task) =>
    tamperFailures(result, task, protectedPaths).map(({ path, exit }) => ({ path, exit }));
  const expected = [{ path: file, exit: "protected-path" }];
  assert.deepEqual(failures(original), expected);
  assert.deepEqual(failures(repair), expected);
});
