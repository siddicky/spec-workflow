import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createNewRulesBuild,
  makeRepo,
  planText,
  tmpRoot,
  write,
} from "./helpers/realign.mjs";

test("a runner invocation after a literal hash is refused", async (t) => {
  const root = tmpRoot("rt-property-escaped-space-");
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
  const name = "runner-escaped-space";
  const repo = makeRepo(root, name, {
    stateDir,
    files: { "formal/tlc-check.sh": "#!/bin/sh\nexit 1\n" },
  });
  const plan = path.join(root, `${name}.plan.md`);
  const command = String.raw`test -n x\ #; sh formal/tlc-check.sh`;
  write(plan, planText({ steps: 1 }).replace(
    "`test -f src/f1.txt`",
    "`" + command + "`",
  ));

  await assert.rejects(
    createNewRulesBuild(tools, root, {
      name,
      repo,
      plan,
      plan_opts: { steps: 1 },
    }),
    /tlc-check\.sh.*spec-guard/s,
  );
});
