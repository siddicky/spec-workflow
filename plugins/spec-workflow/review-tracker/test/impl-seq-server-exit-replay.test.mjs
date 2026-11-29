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

// A server whose exit depends on how many runs it served: it exits nonzero at shutdown after two (`atClose`), or dies in the
// middle of its second create_impl_run call (`midCall`). Either way the failure belongs to the process, not to one sequence.
function fixture(root, behaviour) {
  fs.writeFileSync(path.join(root, "review-tracker.mjs"), `
import readline from "node:readline";
let created = 0;
const requests = readline.createInterface({ input: process.stdin, terminal: false });
requests.on("line", (line) => {
  if (line.trim() && JSON.parse(line).params?.name === "create_impl_run" && ++created >= 2 && ${JSON.stringify(behaviour)} === "midCall") process.exit(9);
});
requests.on("close", () => {
  if (created >= 2 && ${JSON.stringify(behaviour)} === "atClose") process.exit(7);
});
export * from ${JSON.stringify(realServer)};
`);
}

function run(root, label, args) {
  const state = path.join(root, label, "state");
  fs.mkdirSync(state, { recursive: true });
  const child = spawnSync(process.execPath, [
    path.join(here, "impl-seq.mjs"), "--server", root, "--work", path.join(root, label, "work"), "--mode", "real", ...args,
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
  assert.ifError(child.error);
  return { status: child.status, out: child.stdout + child.stderr };
}

for (const behaviour of ["atClose", "midCall"]) {
  test(`a server exit (${behaviour}) is reported with every sequence and replays in a fresh process`, () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-server-exit-")));
    try {
      fixture(root, behaviour);
      const original = run(root, "original", ["--seeds", "5081,5084"]);
      assert.equal(original.status, 1, original.out);
      assert.match(original.out, /server exited \(code (7|9), signal null\)/);
      const file = original.out.match(/^  counterexample: (.+)$/m)?.[1];
      assert.ok(file, original.out);
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      assert.deepEqual(saved.sequences.map((q) => q.seed), [5081, 5084]); // in run order; for midCall the second is the one that died
      for (const q of saved.sequences) assert.ok(Array.isArray(q.tape) && q.tape.length > 0 && [1, 2].includes(q.gen));
      const replay = run(root, "replay", ["--tape", file]);
      assert.equal(replay.status, 1, `saved tape did not reproduce the exit\n${replay.out}`);
      assert.match(replay.out, /server exited \(code (7|9), signal null\)/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}
