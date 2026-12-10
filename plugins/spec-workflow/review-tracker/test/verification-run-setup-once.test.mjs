// Perf sprint 1, item 1: a verification run executes the recipe's setup_cmds once (its own launch step), not again in the deployment snapshot.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, FIXTURE_FEATURE } from "./helpers/verification-map-fixture.mjs";
import { runFeature } from "../server/verification-run.mjs";

const root = tmpRoot("vmap-setup-once-");
const dock = installVmapDocker(root, {});
test.after(() => { dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });

test("setup_cmds run once per verification run", async () => {
  dock.setControl({});
  const counter = path.join(root, "setup-count.txt");
  const { repo, stateDir } = makeMapRepo(root, "repo", {
    stateDir: path.join(root, "state"),
    recipeOverrides: { setup_cmds: [`echo run >> ${counter}`] },
  });
  const result = await runFeature({ stateDir, repo, featureId: FIXTURE_FEATURE });
  assert.ok(result.execution_id);
  const lines = fs.readFileSync(counter, "utf8").split("\n").filter(Boolean);
  assert.equal(lines.length, 1, `setup ran ${lines.length} times`);
});
