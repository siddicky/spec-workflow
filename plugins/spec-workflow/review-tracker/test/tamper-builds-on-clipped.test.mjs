import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan, STEP_CLIP, tamperFailures } from "../server/impl.mjs";

test("clipping a Builds on continuation preserves the protected-path guard", () => {
  const file = "fixtures/golden.json";
  const title = "Change loader.";
  const header = "   Builds on:";
  const firstBullet = "   - `lib/input.txt`";
  const clippedPrefix = [title, "   ", header, firstBullet].join("\n");
  const padding = "   " + "x".repeat(STEP_CLIP - clippedPrefix.length + 5);
  const plan = [
    "## Steps",
    "",
    `1. ${title}`,
    padding,
    header,
    firstBullet,
    `   - \`${file}\``,
    "   Files: `src/loader.mjs`",
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 1 | `node --version` |",
    "",
    "## Protected paths",
    "",
    "- `fixtures/**` golden outputs",
  ].join("\n");

  const { tasks, protectedPaths, problems } = parsePlan(
    plan, process.env.PATH, process.cwd(),
  );
  assert.deepEqual(problems, []);
  assert.deepEqual(tasks[0].builds_on, ["lib/input.txt", file]);
  const failures = tamperFailures(
    { changed_files: [{ path: file, status: "M" }] },
    tasks[0],
    protectedPaths,
  );
  assert.deepEqual(failures.map(({ path, exit }) => ({ path, exit })), [
    { path: file, exit: "protected-path" },
  ]);
});
