import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  claimsOf, installFakeDocker, makeRepo, runtimeFor, tmpRoot, writePlan,
} from "./helpers/realign.mjs";

test("a directly started tracker can retry preflight cleanup with its default state configuration", async (t) => {
  const root = tmpRoot("rt-preflight-direct-retry-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // Keep the direct server's module-relative state inside the temporary fixture.
  const source = fileURLToPath(new URL("../", import.meta.url));
  const tracker = path.join(root, "tracker");
  const dependencies = path.join(source, "server", "node_modules");
  fs.cpSync(path.join(source, "server"), path.join(tracker, "server"), {
    recursive: true,
    filter: (file) => file !== dependencies,
  });
  fs.cpSync(path.join(source, "bin"), path.join(tracker, "bin"), { recursive: true });
  // server/rex.mjs imports ../companions/_shared/process-tree.mjs
  fs.cpSync(path.join(source, "companions"), path.join(tracker, "companions"), { recursive: true });
  if (fs.existsSync(dependencies)) {
    fs.symlinkSync(dependencies, path.join(tracker, "server", "node_modules"), "dir");
  }

  delete process.env.REVIEW_TRACKER_STATE_DIR;
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.XDG_STATE_HOME = path.join(root, "xdg");
  process.env.TMPDIR = root;
  const stateDir = path.join(process.env.XDG_STATE_HOME, "review-tracker");
  const repo = makeRepo(root, "repo", { stateDir });
  const docker = installFakeDocker(root, {
    fail: { down: { status: 1, stderr: "down failed\n" } },
  });
  const { tools } = await import(
    pathToFileURL(path.join(tracker, "server", "review-tracker.mjs")).href
  );

  const result = await tools.preflight_impl_run.run({
    repo,
    plan_path: writePlan(root, "direct-retry"),
    path_env: process.env.PATH,
    runtime: runtimeFor(claimsOf()),
    qa_mcp_servers: { playwright: null },
  });
  assert.equal(result.ready, false);
  assert.equal(result.environment.find(
    ({ kind, item }) => kind === "deployment" && item === "stop"
  )?.ok, false);
  assert.ok(result.deployment?.run_id && result.deployment?.deployment_id);
  assert.equal(docker.calls().filter(({ sub }) => sub === "down").length, 1);

  docker.setControl({});
  const retried = await tools.stop_deployment.run(result.deployment)
    .catch((error) => ({ error: error.message }));
  assert.equal(retried.status, "stopped", retried.error);
  const status = await tools.get_deployment_status.run(result.deployment);
  assert.equal(status.status, "stopped");
  assert.equal(docker.calls().filter(({ sub }) => sub === "down").length, 2);
});
