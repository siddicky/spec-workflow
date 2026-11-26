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
  write,
} from "./helpers/realign.mjs";

test("criterion prose can mention tlc-check.sh alongside an ordinary check", async (t) => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), ".rt-property-scope-"));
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
  const repo = makeRepo(root, "scope", { stateDir });
  const plan = path.join(root, "scope.plan.md");
  write(plan, planText({ steps: 1 }).replace(
    "`test -f src/f1.txt` |",
    "`test -f src/f1.txt` (the tlc-check.sh runner belongs to spec-guard) |",
  ));

  const build = await createNewRulesBuild(tools, root, {
    name: "scope",
    repo,
    plan,
    plan_opts: { steps: 1 },
  });
  assert.equal(build.resumed, false);
});
