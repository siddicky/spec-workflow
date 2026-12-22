// `host_mounts` through the build path: preflight_impl_run -> create_impl_run -> a lane's start_deployment mounts them, and a
// re-pointed source refuses the next one. In-process, with the fake docker; every directory is under os.tmpdir() (tmpRoot).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, write, makeRepo, claimsOf, execRules, createNewRulesBuild, refused, installFakeDocker, drivers,
} from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-host-mounts-build-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions"),
});
const { tools } = await import("../server/review-tracker.mjs");
const dock = installFakeDocker(root, {});
const D = drivers(tools);

test("a build's lane deployment binds the host mounts, and a re-pointed source refuses the next one", async () => {
  const first = path.join(root, "library-1");
  const second = path.join(root, "library-2");
  write(path.join(first, "a.txt"), "1\n");
  write(path.join(second, "a.txt"), "2\n");
  const link = path.join(root, "library");
  fs.symlinkSync(first, link);
  const repo = makeRepo(root, "app", {
    stateDir,
    files: { ".gitignore": "auth/\n" },
    recipeOverrides: {
      secret_files: ["auth/state.json"],
      host_mounts: {
        binds: [{ source: "../library", service: "web", target: "/mnt/lib" }],
        secrets: [{ file: "auth/state.json", service: "web", target: "/run/host/state.json" }],
      },
    },
  });
  // the recipe was approved before the secret existed; its resolved path is the same once it does
  write(path.join(repo, "auth", "state.json"), "{}\n");

  const plan_opts = { steps: 1 };
  dock.setControl({ exec: execRules(claimsOf(plan_opts)) });
  const run = await createNewRulesBuild(tools, root, { name: "host-mounts", repo, plan_opts });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  const started = await D.call("start_deployment", { run_id: run.run_id, lane_id: lane.lane_id });
  const up = dock.calls().filter((c) => c.sub === "up").at(-1);
  assert.deepEqual(up.mounts.web.filter((m) => m.target !== "/spec-ralph/changed-files.txt").map(({ source, target, read_only }) => [source, target, read_only]),
    [[first, "/mnt/lib", true], [path.join(repo, "auth", "state.json"), "/run/host/state.json", true]]);
  await D.call("stop_deployment", { run_id: run.run_id, deployment_id: started.deployment_id });

  fs.rmSync(link);
  fs.symlinkSync(second, link);
  const ups = dock.calls().filter((c) => c.sub === "up").length;
  const message = await refused(D.call("start_deployment", { run_id: run.run_id, lane_id: lane.lane_id }));
  assert.match(message, /not approved.*no longer resolves where it did/s);
  assert.equal(dock.calls().filter((c) => c.sub === "up").length, ups, "nothing was started");
});
