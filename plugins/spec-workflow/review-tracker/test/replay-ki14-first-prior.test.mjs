import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { PLUGIN_ROOT, setupTestEnv } from "./helpers/env.mjs";
import { createConnectedRepo } from "./helpers/replay-connected.mjs";

const { runDriver } = await import(path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/replay-driver.mjs"));
const { driverFilesOf } = await import(path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/replay-verdict.mjs"));

test("P-8.5 a first PARTIAL has the same prior-answer input with or without a note", async () => {
  const env = setupTestEnv("rt-ki14-first-prior-");
  after(env.cleanup);
  const repo = createConnectedRepo(path.join(env.root, "tree"));
  const folder = repo.folder("KI-14");
  const config = JSON.parse(readFileSync(path.join(folder, "replay.json"), "utf8"));
  const { runs, reason } = await runDriver({
    repo: repo.dir, commit: repo.head, config,
    driverFiles: driverFilesOf(folder), runs: config.control_runs,
  });
  assert.equal(reason, undefined);

  const firstPartials = runs
    .map((lines) => lines.find(({ action, refused }) => action === "Record" && !refused))
    .filter((line) => line?.inputs.v === "PARTIAL");
  const notes = firstPartials.filter(({ inputs }) => inputs.b === "filed");
  const bare = firstPartials.filter(({ inputs }) => inputs.b === "none");
  assert.ok(notes.length > 0 && bare.length > 0, "both first-review forms must be exercised");
  for (const { inputs } of [...notes, ...bare]) {
    assert.equal(inputs.others, true, `first PARTIAL with block type ${inputs.b}`);
  }
});
