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
const server = new URL("../server/review-tracker.mjs", import.meta.url).href;
const diagnostic = /^fixture shutdown diagnostic after two corpus entries$/m;

test("the advertised corpus shutdown counterexample replays on a fresh server", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-corpus-shutdown-")));
  try {
    fs.writeFileSync(path.join(root, "review-tracker.mjs"), `
import readline from "node:readline";
let created = 0;
const requests = readline.createInterface({ input: process.stdin, terminal: false });
requests.on("line", (line) => {
  if (line.trim() && JSON.parse(line).params?.name === "create_impl_run") created++;
});
requests.on("close", () => {
  if (created >= 2) process.stderr.write("fixture shutdown diagnostic after two corpus entries\\n");
});
export * from ${JSON.stringify(server)};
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

    const corpus = path.join(root, "corpus");
    const recorded = run("record", ["--seeds", "5081,5084", "--record-tapes", corpus]);
    assert.equal(recorded.status, 1, recorded.out);
    assert.match(recorded.out, diagnostic);
    assert.deepEqual(fs.readdirSync(corpus).sort(), ["real-5081.json", "real-5084.json"]);

    const original = run("corpus-run", ["--corpus", corpus]);
    assert.equal(original.status, 1, original.out);
    assert.match(original.out, diagnostic);
    const file = original.out.match(/^  counterexample: (.+)$/m)?.[1];
    assert.ok(file, original.out);

    const replay = run("replay", ["--tape", file]);
    assert.equal(replay.status, 1, `the advertised counterexample lost the shutdown failure\n${replay.out}`);
    assert.match(replay.out, diagnostic);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
