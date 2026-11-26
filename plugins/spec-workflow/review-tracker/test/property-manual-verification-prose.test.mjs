import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import {
  createNewRulesBuild,
  makeRepo,
  planText,
  runtimeFor,
  write,
} from "./helpers/realign.mjs";

test("manual Verification prose may mention the property runner", async (t) => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), ".rt-manual-prose-"));
  const stateDir = path.join(root, "state");
  const overrides = {
    HOME: path.join(root, "home"),
    TMPDIR: root,
    REVIEW_TRACKER_NO_STDIO: "1",
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
    TYPESAFE_API_KEY: undefined,
    REVIEW_TRACKER_JEV_FAKE: undefined,
    SPEC_RALPH_EXECUTOR_CMD: undefined,
  };
  const saved = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
  const setEnvironment = (values) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  t.after(() => {
    setEnvironment(saved);
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.mkdirSync(overrides.HOME);
  setEnvironment(overrides);

  const { tools } = await import("../server/review-tracker.mjs");
  const repo = makeRepo(root, "manual-prose", { stateDir });
  const plan = path.join(root, "manual-prose.plan.md");
  write(plan, planText({
    steps: 1,
    extra: "\n## Verification\n\n- [manual:receipt] Read the receipt and confirm it identifies `tlc-check.sh` as the spec-guard runner.\n",
  }));

  const build = await createNewRulesBuild(tools, root, {
    name: "manual-prose",
    repo,
    plan,
    plan_opts: { steps: 1 },
    runtime: runtimeFor(["AC-1", "manual:receipt"], { manual: ["manual:receipt"] }),
  });
  assert.equal(build.resumed, false);
});
