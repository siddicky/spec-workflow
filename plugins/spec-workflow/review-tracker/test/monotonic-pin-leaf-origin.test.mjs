import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { defectViews } from "../server/gate-model.mjs";

const here = (file) => fileURLToPath(new URL(file, import.meta.url));

if (process.env.MONOTONIC_BORROWED_BODY_FIXTURE === "1") {
  const borrowed = defectViews.bind(null, { findings: [] });
  test("P-1.1 borrowed body", borrowed);
  test("P-1.2 borrowed body", borrowed);
} else {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;

  const cases = [
    {
      name: "explicit verification credits a real leaf without process isolation",
      args: ["--verify-files", here("./reach-skill-text.test.mjs")],
      env: { ...env, NODE_OPTIONS: "--test-isolation=none" },
      expected: 0,
    },
    {
      name: "pin verification credits real leaves without process isolation",
      args: ["P-6", here("./monotonic-gate-model.test.mjs")],
      env: { ...env, NODE_OPTIONS: "--test-isolation=none" },
      expected: 0,
    },
    ...["--verify-files", "P-1"].map((mode) => ({
      name: `${mode} rejects a file with only borrowed bodies`,
      args: [mode, fileURLToPath(import.meta.url)],
      env: { ...env, MONOTONIC_BORROWED_BODY_FIXTURE: "1" },
      expected: 1,
    })),
  ];

  for (const scenario of cases) {
    test(scenario.name, () => {
      const run = spawnSync(process.execPath, [
        here("./monotonic-pins.mjs"), ...scenario.args,
      ], { env: scenario.env, encoding: "utf8" });
      assert.ifError(run.error);
      assert.equal(run.status, scenario.expected, run.stdout + run.stderr);
    });
  }
}
