import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const realServer = new URL("../server/impl.mjs", import.meta.url).href;
const failure = /^  after impl_status: next\[0\] names no call this driver can issue: unsupported fixture hint$/m;

test("default shrinking leaves a replayable tape for an early invariant failure", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-empty-shrink-")));
  try {
    fs.writeFileSync(path.join(root, "impl.mjs"), `
import { registerImplTools as registerRealTools } from ${JSON.stringify(realServer)};

export function registerImplTools(tools, helpers) {
  registerRealTools(tools, helpers);
  const runStatus = tools.impl_status.run;
  tools.impl_status.run = (params) => ({
    ...runStatus(params),
    next: ["unsupported fixture hint"],
  });
}
`);

    function run(work, args) {
      const child = spawnSync(process.execPath, [
        path.join(here, "impl-seq.mjs"),
        "--server", root,
        "--work", path.join(root, work),
        "--mode", "inproc",
        ...args,
      ], { env: childEnv(), encoding: "utf8", timeout: 30_000 });
      assert.ifError(child.error);
      const output = child.stdout + child.stderr;
      assert.equal(child.status, 1, output);
      assert.match(output, failure);
      return output;
    }

    const output = run("original", ["--seeds", "1"]);
    const saved = output.match(/^  counterexample: (.+)$/m);
    assert.ok(saved, `expected a counterexample after default shrinking\n${output}`);
    const { tape } = JSON.parse(fs.readFileSync(saved[1], "utf8"));
    assert.ok(Array.isArray(tape) && tape.length > 0);
    run("replay", ["--tape", saved[1]]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
