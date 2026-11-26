import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  createNewRulesBuild,
  makeRepo,
  planText,
  runtimeFor,
  tmpRoot,
  write,
} from "./helpers/realign.mjs";

test("an ordinary pin description can document property-marker syntax", async (t) => {
  const root = tmpRoot("rt-property-marker-prose-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stateDir = path.join(root, "state");
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  Object.assign(process.env, {
    HOME: home,
    REVIEW_TRACKER_NO_STDIO: "1",
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
  });
  delete process.env.TYPESAFE_API_KEY;
  delete process.env.REVIEW_TRACKER_JEV_FAKE;
  delete process.env.SPEC_RALPH_EXECUTOR_CMD;

  const { tools } = await import("../server/review-tracker.mjs");
  const name = "property-marker-prose";
  const repo = makeRepo(root, name, { stateDir });
  const plan = path.join(root, `${name}.plan.md`);
  write(plan, planText({
    steps: 1,
    extra: "\n## Pins\n\n- P-1.1 The help page documents `[property: model]` syntax.\n",
  }));

  const build = await createNewRulesBuild(tools, root, {
    name,
    repo,
    plan,
    plan_opts: { steps: 1 },
    runtime: runtimeFor(["AC-1", "P-1.1"]),
  });
  assert.equal(build.resumed, false);
});
