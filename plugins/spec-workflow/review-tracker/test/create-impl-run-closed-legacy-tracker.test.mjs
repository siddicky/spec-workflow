// A closed implementation run written by an older plugin (no tracker_format) does not block the next build of the repo:
// create_impl_run archives it as it archives any closed run. An open one of that format is still refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, makeRepo, createNewRulesBuild, refused, installFakeDocker, execRules, claimsOf } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-closed-legacy-tracker-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions"),
});
const { tools } = await import("../server/review-tracker.mjs");
installFakeDocker(root, { exec: execRules(claimsOf({ steps: 3 })) });

const legacy = (status) => ({
  kind: "implement", run_id: `i-legacy-${status}`, status, outcome: status === "closed" ? "aborted" : null,
  server_version: "1.28.0", plan_path: "/elsewhere/old.plan.md", tasks: {}, lanes: {},
});

test("a closed tracker from an older plugin is archived, not refused", async () => {
  const repo = makeRepo(root, "closed-legacy", { stateDir });
  const tf = path.join(repo, ".spec-ralph", "tracker.json");
  write(tf, legacy("closed"));
  const run = await createNewRulesBuild(tools, root, { name: "closed-legacy", repo });
  assert.match(run.run_id, /^i-/);
  const archived = fs.readdirSync(path.dirname(tf)).filter((f) => f.startsWith("tracker-i-legacy-closed-"));
  assert.equal(archived.length, 1, "the legacy tracker is kept under its archive name");
  assert.equal(JSON.parse(fs.readFileSync(tf, "utf8")).run_id, run.run_id);
  await tools.close_impl_run.run({ run_id: run.run_id, outcome: "aborted", reason: "test" });
});

test("an open tracker from an older plugin is still refused", async () => {
  const repo = makeRepo(root, "open-legacy", { stateDir });
  write(path.join(repo, ".spec-ralph", "tracker.json"), legacy("open"));
  const msg = await refused(createNewRulesBuild(tools, root, { name: "open-legacy", repo }));
  assert.match(msg, /was written by state format none/);
});
