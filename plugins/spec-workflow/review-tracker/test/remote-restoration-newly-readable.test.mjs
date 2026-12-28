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
  read,
} from "./helpers/realign.mjs";

let env;
after(() => env.cleanup());
env = setupTestEnv("rt-remote-restoration-newly-readable-");

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const options = { steps: 2 };
const pushName = "origin#push:no-push";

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

for (const [title, withBranch] of [
  ["an empty bare repository", false],
  ["a bare repository containing a run commit", true],
]) {
  test(`P-4.2 fetch recovery preserves the hold for ${title}`, async () => {
    const root = fs.mkdtempSync(path.join(env.root, "build-"));
    const repo = makeRepo(root, "repo", { stateDir: env.stateDir });
    const fetchRepo = path.join(root, "origin.git");
    const pushRepo = path.join(repo, "no-push");
    initBare(fetchRepo);
    git(fetchRepo, "fetch", "-q", repo, "main:main");
    git(repo, "remote", "add", "origin", fetchRepo);
    git(repo, "config", "remote.origin.pushurl", "no-push");

    const run = await createNewRulesBuild(tools, root, { repo, plan_opts: options });
    fs.renameSync(fetchRepo, `${fetchRepo}.away`);
    const first = await merge(run, 1);
    assert.deepEqual(first.remote_holds.map(({ remote }) => remote), ["origin"]);

    initBare(pushRepo);
    if (withBranch) {
      const branch = read(run.state_file).integration_branch;
      git(pushRepo, "fetch", "-q", repo, `${branch}:refs/heads/published`);
      assert.equal(git(pushRepo, "rev-parse", "refs/heads/published"), first.head_sha);
    }

    fs.renameSync(`${fetchRepo}.away`, fetchRepo);
    const restored = await D.call("resolve_remote_hold", {
      run_id: run.run_id,
      incident_id: first.remote_holds[0].id,
      resolution: "verification_restored",
      evidence: "Restored the original fetch repository.",
    });
    assert.equal(restored.incident.resolution.kind, "verification_restored");

    const heldDuringRecovery = read(run.state_file).remote_incidents.some(
      ({ remote, classification, resolution }) =>
        remote === pushName && classification !== "external_movement" && !resolution,
    );
    if (heldDuringRecovery) return;

    await D.gateReview(run);
    const next = await merge(run, 2);
    assert.deepEqual(next.remote_holds.map(({ remote }) => remote), [pushName]);
  });
}
