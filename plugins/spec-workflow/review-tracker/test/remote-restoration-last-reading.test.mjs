import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { setupTestEnv } from "./helpers/env.mjs";
import {
  claimsOf,
  createNewRulesBuild,
  drivers,
  execRules,
  git,
  installFakeDocker,
  makeRepo,
} from "./helpers/realign.mjs";

let env;
after(() => env.cleanup());
env = setupTestEnv("rt-remote-restoration-last-reading-");

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const options = { steps: 2 };
installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(claimsOf(options)),
});

function initBare(dir) {
  fs.mkdirSync(dir);
  git(dir, "init", "-q", "--bare", "-b", "main");
}

async function merge(run, step) {
  const task = `T-${step}`;
  await D.call("route_wave", { run_id: run.run_id, candidates: [task] });
  const { lane, rec } = await D.iterate(
    run, task, `mkdir -p src && echo ok > src/f${step}.txt`,
  );
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  await D.attest(run, lane.lane_id, task);
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged.failing));
  return merged;
}

test("fetch recovery refuses to discard the last readable push snapshot", async () => {
  const repo = makeRepo(env.root, "repo", { stateDir: env.stateDir });
  const fetchRepo = path.join(env.root, "origin.git");
  const pushRepo = path.join(repo, "no-push");
  initBare(fetchRepo);
  git(fetchRepo, "fetch", "-q", repo, "main:main");
  git(repo, "remote", "add", "origin", fetchRepo);
  git(repo, "config", "remote.origin.pushurl", "no-push");

  const run = await createNewRulesBuild(tools, env.root, { repo, plan_opts: options });
  assert.deepEqual((await merge(run, 1)).remote_holds, []);
  await D.gateReview(run);

  initBare(pushRepo);
  fs.renameSync(fetchRepo, `${fetchRepo}.away`);
  const { remote_holds: holds } = await merge(run, 2);
  assert.deepEqual(holds.map(({ remote }) => remote).sort(), [
    "origin", "origin#push:no-push",
  ]);
  const fetchHold = holds.find(({ remote }) => remote === "origin");
  const pushHold = holds.find(({ remote }) => remote === "origin#push:no-push");
  assert.equal(fetchHold.after, null);
  assert.notEqual(pushHold.after, null);

  await D.call("resolve_remote_hold", {
    run_id: run.run_id,
    incident_id: pushHold.id,
    resolution: "acknowledged_publication",
    evidence: "Inspected the newly readable bare repository.",
  });

  fs.rmSync(pushRepo, { recursive: true });
  fs.renameSync(`${fetchRepo}.away`, fetchRepo);
  await assert.rejects(
    () => D.call("resolve_remote_hold", {
      run_id: run.run_id,
      incident_id: fetchHold.id,
      resolution: "verification_restored",
      evidence: "Restored the fetch repository.",
    }),
    /remote verification still unavailable/,
  );
});
