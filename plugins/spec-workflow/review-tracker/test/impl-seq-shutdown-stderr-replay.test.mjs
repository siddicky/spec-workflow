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
const diagnostic = "fixture shutdown diagnostic after multiple runs";

test("shutdown stderr counterexample reproduces in a fresh process", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-shutdown-stderr-")));
  try {
    fs.writeFileSync(path.join(root, "review-tracker.mjs"), `
import readline from "node:readline";

let created = 0;
const requests = readline.createInterface({ input: process.stdin, terminal: false });
requests.on("line", (line) => {
  if (line.trim() && JSON.parse(line).params?.name === "create_impl_run") created++;
});
requests.on("close", () => {
  if (created >= 2) process.stderr.write(${JSON.stringify(`${diagnostic}\n`)});
});

export * from ${JSON.stringify(realServer)};
`);

    function run(label, args) {
      const state = path.join(root, label, "state");
      fs.mkdirSync(state, { recursive: true });
      const child = spawnSync(process.execPath, [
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
      assert.ifError(child.error);
      return { status: child.status, out: child.stdout + child.stderr };
    }

    const original = run("original", ["--seeds", "5081,5084"]);
    assert.equal(original.status, 1, original.out);
    assert.match(original.out, /^fixture shutdown diagnostic after multiple runs$/m);
    const counterexample = original.out.match(/^  counterexample: (.+)$/m)?.[1];
    assert.ok(counterexample, original.out);
    const { tape } = JSON.parse(fs.readFileSync(counterexample, "utf8"));
    assert.ok(Array.isArray(tape) && tape.length > 0);

    const replay = run("replay", ["--tape", counterexample]);
    assert.equal(replay.status, 1, `saved tape did not reproduce the shutdown failure\n${replay.out}`);
    assert.match(replay.out, /^fixture shutdown diagnostic after multiple runs$/m);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
