import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { spawnSync } from "node:child_process";
import { drivers, installFakeDocker, makeRepo, read, tmpRoot, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-host-secret-state-");
const stateDir = path.join(root, "state");
after(() => fs.rmSync(root, { recursive: true, force: true }));
Object.assign(process.env, { REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir, REVIEW_TRACKER_JEV_FAKE: "1" });
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true);
const { call, merge } = drivers(tools);
const fixturePlan = (name, command) => {
  const plan = path.join(root, `${name}.plan.md`);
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
  return plan;
};

test("the host stores no Compose secret-file value in run state", async () => {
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
    RT_PARITY_HOST_MARKER: path.join(root, "host-ran"),
  });
  installFakeDocker(root, { model });
  const repo = makeRepo(root, "repo", {
    stateDir,
    files: { "deploy.secret": `${secret}\n`, "verify.sh": script },
  });

  const plan = fixturePlan("fixture", command);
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

test("P-5.1 a refused host delta's fix task shows its last output with the secret redacted", async () => {
  const secret = "fixture-amber-77";
  const model = {
    services: { web: { build: { context: "." }, secrets: ["login"] } },
    secrets: { login: { file: "./deploy.secret" } },
  };
  const marker = path.join(root, "refused-host-ran");
  const command = "sh verify.sh";
  const script = [
    'value=$(cat deploy.secret)',
    `if [ -e "${marker}" ]; then`,
    '  printf "sh: deploy: not found while using %s\\n" "$value"',
    '  exit 127',
    'fi',
    `: > "${marker}"`,
    'printf "Error: lookup failed for %s\\n" "$value"',
    'exit 2',
  ].join("\n");
  installFakeDocker(root, { model });
  const repo = makeRepo(root, "refused", {
    stateDir,
    files: { "deploy.secret": `${secret}\n`, "verify.sh": script },
  });
  const build = await call("create_impl_run", {
    repo, plan_path: fixturePlan("refused", command), path_env: process.env.PATH, setup_cmds: [],
    qa_mcp_servers: { playwright: null },
  });
  await call("resolve_task", {
    run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "fixture",
  });
  await call("route_wave", { run_id: build.run_id, candidates: [] });
  let merged = await merge(build);
  while (read(build.state_file).waves.at(-1).verification_retry) {
    const retried = await call("retry_wave_verification", { run_id: build.run_id });
    const ran = spawnSync("/bin/sh", ["-c", retried.command], { encoding: "utf8", timeout: 120000, env: process.env });
    assert.equal(ran.status, 0, ran.stderr);
    merged = await call("record_wave_merge", { run_id: build.run_id });
  }
  assert.equal(merged.all_checks_passed, false);
  const fix = read(build.state_file).tasks.find((t) => t.source === "verification");
  assert.ok(fix, "the failing Verification command became a fix task");
  assert.match(fix.step_text, /cannot be compared with the base's/);
  assert.match(fix.step_text, /Last output:\n[^]*not found while using \[redacted\]/);
  assert.equal(fix.step_text.includes(secret), false);
  assert.equal(fs.readFileSync(build.state_file, "utf8").includes(secret), false);
});
