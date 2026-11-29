import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tracker = path.resolve(here, "..");
const realServer = new URL("../server/review-tracker.mjs", import.meta.url).href;

test("a real sequence reported failed for server stderr leaves a replayable tape", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-real-stderr-")));
  try {
    fs.writeFileSync(path.join(root, "review-tracker.mjs"), `
let pending = "";
process.stdin.on("data", (chunk) => {
  pending += chunk.toString();
  for (let end; (end = pending.indexOf("\\n")) >= 0;) {
    const line = pending.slice(0, end);
    pending = pending.slice(end + 1);
    if (line.trim() && JSON.parse(line).params?.name === "create_impl_run") {
      process.stderr.write("fixture diagnostic during create_impl_run\\n");
    }
  }
});
export * from ${JSON.stringify(realServer)};
`);

    function run(label, args) {
      const state = path.join(root, label, "state");
      fs.mkdirSync(state, { recursive: true });
      const result = spawnSync(process.execPath, [
        path.join(here, "impl-seq.mjs"),
        "--server", root,
        "--work", path.join(root, label, "work"),
        "--mode", "real",
        ...args,
      ], {
        encoding: "utf8",
        env: childEnv({
          REVIEW_TRACKER_JEV_FAKE: "1",
          REVIEW_TRACKER_STATE_DIR: state,
          REVIEW_TRACKER_COMPANION_ROOT: path.join(tracker, "companions"),
          SPEC_RALPH_SERVER_ROOT: tracker,
        }),
        timeout: 90_000,
      });
      assert.ifError(result.error);
      const output = result.stdout + result.stderr;
      assert.equal(result.status, 1, output);
      assert.match(output, /^FAIL: real server wrote to stderr:\nfixture diagnostic during create_impl_run$/m);
      return output;
    }

    const original = run("original", ["--seeds", "5081"]);
    const saved = original.match(/^  counterexample: (.+)$/m);
    assert.ok(saved, `expected a tape for the reported failure\n${original}`);
    const { tape } = JSON.parse(fs.readFileSync(saved[1], "utf8"));
    assert.ok(Array.isArray(tape) && tape.length > 0);
    run("replay", ["--tape", saved[1]]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
