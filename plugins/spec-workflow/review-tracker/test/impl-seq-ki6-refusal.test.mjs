import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tracker = path.dirname(here);

test("seed 45 rejects a different paused assignment refusal", (t) => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-ki6-")));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const server = path.join(tracker, "server");
  const copy = path.join(scratch, "server");
  const modules = path.join(server, "node_modules");
  const bin = path.join(scratch, "bin");
  fs.mkdirSync(bin);
  fs.copyFileSync(path.join(tracker, "bin", "check-delta.mjs"), path.join(bin, "check-delta.mjs"));
  fs.cpSync(server, copy, { recursive: true, filter: (file) => file !== modules });
  fs.symlinkSync(modules, path.join(copy, "node_modules"));

  function run(label) {
    const state = path.join(scratch, `${label}-state`);
    fs.mkdirSync(state);
    const source = { ...process.env };
    delete source.SPEC_RALPH_EXECUTOR_CMD;
    const result = spawnSync(process.execPath, [
      path.join(here, "impl-seq.mjs"),
      "--server", copy,
      "--work", path.join(scratch, `${label}-work`),
      "--mode", "inproc",
      "--gen", "2",
      "--seeds", "45",
      "--no-shrink",
    ], {
      env: childEnv({
        REVIEW_TRACKER_JEV_FAKE: "1",
        REVIEW_TRACKER_STATE_DIR: state,
        REVIEW_TRACKER_COMPANION_ROOT: path.join(tracker, "companions"),
        SPEC_RALPH_SERVER_ROOT: tracker,
      }, source),
      encoding: "utf8",
      timeout: 60000,
    });
    assert.ifError(result.error);
    return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
  }

  // KI-6 is fixed: a paused run now advertises only the reset half of the compound hint, so seed 45 passes without reaching it
  const clean = run("clean");
  assert.equal(clean.status, 0, clean.output);
  assert.doesNotMatch(clean.output, /^KNOWN ISSUE KI-6 /m);

  // restore the compound hint in the copy, which brings back the path KI-6 named: the driver tolerates the documented pause refusal
  const hints = path.join(copy, "orchestration.mjs");
  const hintSource = fs.readFileSync(hints, "utf8");
  const split = "return [reset?.[1] ?? hint];";
  assert.equal(hintSource.split(split).length, 2);
  fs.writeFileSync(hints, hintSource.replace(split, () => "return [hint];"));
  const control = run("control");
  assert.equal(control.status, 0, control.output);
  assert.match(control.output, /^KNOWN ISSUE KI-6 .*seed 45 tape /m);

  const file = path.join(copy, "impl.mjs");
  const source = fs.readFileSync(file, "utf8");
  const original = 'if (s.pause) throw new ToolError(`run ${s.run_id} is paused';
  assert.equal(source.split(original).length, 2);
  const prefix = "    " + original;
  const start = source.indexOf(prefix);
  assert.ok(start >= 0);
  const end = source.indexOf("\n", start);
  const differentReason = '    if (s.pause) throw new ToolError("receipt validation is paused");';
  fs.writeFileSync(file, source.slice(0, start) + differentReason + source.slice(end));

  const replay = run("different-reason");
  assert.equal(replay.status, 1, replay.output);
  assert.match(replay.output, /^FAIL: inproc sequence seed 45\b/m);
  assert.match(replay.output, /receipt validation is paused/);
  assert.doesNotMatch(replay.output, /^KNOWN ISSUE KI-6 /m);
});
