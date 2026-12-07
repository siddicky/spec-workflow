import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { drivers, installFakeDocker, makeRepo, read, tmpRoot, write } from "./helpers/realign.mjs";

test("the host stores no Compose secret-file value in run state", async (t) => {
  const root = tmpRoot("rt-host-secret-state-");
  const stateDir = path.join(root, "state");
  const secret = "fixture-coral-42";
  const model = {
    services: { web: { build: { context: "." }, secrets: ["login"] } },
    secrets: { login: { file: "./deploy.secret" } },
  };
  const command = "sh verify.sh";
  const script = [
    'value=$(cat deploy.secret)',
    'if [ -e "$RT_PARITY_HOST_MARKER" ]; then',
    '  printf "Error: connection refused for %s\\n" "$value"',
    'else',
    '  : > "$RT_PARITY_HOST_MARKER"',
    '  printf "Error: lookup failed for %s\\n" "$value"',
    'fi',
    'exit 2',
  ].join("\n");
  Object.assign(process.env, {
    REVIEW_TRACKER_NO_STDIO: "1",
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_JEV_FAKE: "1",
    RT_PARITY_HOST_MARKER: path.join(root, "host-ran"),
  });
  installFakeDocker(root, { model });
  const repo = makeRepo(root, "repo", {
    stateDir,
    files: { "deploy.secret": `${secret}\n`, "verify.sh": script },
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const plan = path.join(root, "fixture.plan.md");
  write(plan, `# Fixture
> Status: APPROVED by user

## Steps

1. **Keep the readme.** Files: \`README.md\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |

## Verification

- \`${command}\`
`);
  const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
  setLegacyRules(true);
  const { call, merge } = drivers(tools);
  const build = await call("create_impl_run", {
    repo, plan_path: plan, path_env: process.env.PATH, setup_cmds: [],
    qa_mcp_servers: { playwright: null },
  });
  await call("resolve_task", {
    run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "fixture",
  });
  await call("route_wave", { run_id: build.run_id, candidates: [] });
  const merged = await merge(build);
  assert.equal(merged.all_checks_passed, false);
  const stored = fs.readFileSync(build.state_file, "utf8");
  assert.equal(stored.includes(secret), false);
  const row = read(build.state_file).waves.at(-1).merge.verification[0];
  assert.deepEqual(row.new_sigs, ["Error: connection refused for [redacted]"]);
  assert.deepEqual(read(build.state_file).verification_baseline.checks[0].sigs, ["Error: lookup failed for [redacted]"]);
});
