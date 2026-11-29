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

test("corpus entry IDs come from the filenames on disk", (t) => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-corpus-id-")));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const corpus = path.join(scratch, "corpus");
  const state = path.join(scratch, "state");
  fs.mkdirSync(corpus);
  fs.mkdirSync(state);

  const tape = JSON.parse(fs.readFileSync(path.join(here, "corpus", "impl-seq", "seed-12684.json"), "utf8"));
  const entry = path.join(corpus, "actual-entry.json");
  const source = { ...process.env };
  delete source.SPEC_RALPH_EXECUTOR_CMD;
  const env = childEnv({
    REVIEW_TRACKER_JEV_FAKE: "1",
    REVIEW_TRACKER_STATE_DIR: state,
    REVIEW_TRACKER_COMPANION_ROOT: path.join(tracker, "companions"),
    SPEC_RALPH_SERVER_ROOT: tracker,
  }, source);

  function reportedIds(document) {
    fs.writeFileSync(entry, JSON.stringify(document));
    const result = spawnSync(process.execPath, [
      path.join(here, "impl-seq.mjs"),
      "--server", path.join(tracker, "server"),
      "--work", path.join(scratch, "work"),
      "--mode", "inproc",
      "--corpus", corpus,
    ], { env, encoding: "utf8", timeout: 60000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    return [...result.stdout.matchAll(/^CORPUS (\S+) pass$/gm)].map((match) => match[1]);
  }

  assert.deepEqual(reportedIds(tape), ["actual-entry"]);
  assert.deepEqual(reportedIds({ ...tape, file: "different-entry.json" }), ["actual-entry"]);
});
