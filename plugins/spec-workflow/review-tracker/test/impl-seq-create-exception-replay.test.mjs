import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

test("a create_impl_run exception preserves the generated input for replay", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-create-exception-")));
  try {
    fs.writeFileSync(path.join(root, "impl.mjs"), `
import fs from "node:fs";
export function registerImplTools(tools) {
  tools.create_impl_run = {
    async run(params) {
      const plan = fs.readFileSync(params.plan_path, "utf8");
      console.log("GENERATED " + JSON.stringify({
        plan,
        waveCap: params.wave_cap,
        laneCap: params.lane_iter_cap,
        maxLanes: params.max_lanes,
      }));
      throw new Error("fixture rejects the generated plan");
    },
  };
}
`);

    function run(work, args) {
      const child = spawnSync(process.execPath, [
        path.join(here, "impl-seq.mjs"),
        "--server", root,
        "--work", path.join(root, work),
        "--mode", "inproc",
        "--no-shrink",
        ...args,
      ], { encoding: "utf8", env: childEnv(), timeout: 30_000 });
      assert.ifError(child.error);
      assert.equal(child.status, 1, child.stdout + child.stderr);
      assert.match(child.stdout, /^  driver error: Error: fixture rejects the generated plan/m);
      const input = child.stdout.match(/^GENERATED (.+)$/m);
      assert.ok(input, child.stdout);
      return { output: child.stdout, input: JSON.parse(input[1]) };
    }

    const original = run("original", ["--seeds", "1"]);
    const saved = original.output.match(/^  counterexample: (.+)$/m);
    assert.ok(saved, `expected a saved tape for the generated input\n${original.output}`);
    const counterexample = JSON.parse(fs.readFileSync(saved[1], "utf8"));
    assert.ok(Array.isArray(counterexample.tape) && counterexample.tape.length > 0);
    const replay = run("replay", ["--tape", saved[1]]);
    assert.deepEqual(replay.input, original.input);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
