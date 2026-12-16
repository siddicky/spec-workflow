// A Verification failure that a retry reproduces on the same head with the same failure lines is deterministic (AC-14
// wave 3: three tsc errors in a test stub; 4K wave 5): the tracker opens the repair task after that first retry instead
// of spending a second ~8 minute retry. A failure whose lines change between runs still gets both retries.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { spawnSync } from "node:child_process";
import { drivers, installFakeDocker, makeRepo, read, tmpRoot, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-deterministic-retry-");
const stateDir = path.join(root, "state");
after(() => fs.rmSync(root, { recursive: true, force: true }));
Object.assign(process.env, { REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir, REVIEW_TRACKER_JEV_FAKE: "1" });
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true);
const { call, merge } = drivers(tools);
installFakeDocker(root, {});

async function build(name, failing) {
  const marker = path.join(root, `${name}-base-ran`);
  const counter = path.join(root, `${name}-count`);
  // the first run (the base baseline) passes; every later run fails
  const script = [`if [ ! -e "${marker}" ]; then : > "${marker}"; exit 0; fi`, failing(counter), "exit 2"].join("\n");
  const repo = makeRepo(root, name, { stateDir, files: { "verify.sh": script } });
  const plan = path.join(root, `${name}.plan.md`);
  write(plan, `# Fixture\n> Status: APPROVED by user\n\n## Steps\n\n1. **Keep the readme.** Files: \`README.md\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n\n## Verification\n\n- \`sh verify.sh\`\n`);
  const run = await call("create_impl_run", { repo, plan_path: plan, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null } });
  await call("resolve_task", { run_id: run.run_id, task_id: "T-1", resolution: "on_base", reason: "fixture" });
  await call("route_wave", { run_id: run.run_id, candidates: [] });
  await merge(run);
  return run;
}
async function retry(run) {
  const retried = await call("retry_wave_verification", { run_id: run.run_id });
  const ran = spawnSync("/bin/sh", ["-c", retried.command], { encoding: "utf8", timeout: 120000, env: process.env });
  assert.equal(ran.status, 0, ran.stderr);
  return call("record_wave_merge", { run_id: run.run_id });
}

test("the same failure lines on the same head after one retry open the repair task at once", async () => {
  const run = await build("same", () => `echo "src/stub.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'."`);
  assert.equal(read(run.state_file).waves.at(-1).verification_retry, true, "the first failure still gets a retry");
  await retry(run);
  const s = read(run.state_file);
  const wave = s.waves.at(-1);
  assert.equal(wave.verification_attempts.length, 1);
  assert.equal(wave.verification_retry, false, "no second retry");
  assert.equal(wave.merge.deterministic_failure, true);
  assert.ok(s.tasks.some((t) => t.source === "verification"), "the repair task is open");
  assert.ok(s.events.some((e) => /same failure lines: repair task now/.test(e.what ?? e)), "the shortcut is logged");
  await assert.rejects(async () => call("retry_wave_verification", { run_id: run.run_id }), /a rerun cannot change it: route the verification repair task/);
});

test("failure lines that change between runs still get both retries", async () => {
  const run = await build("changing", (counter) => `printf x >> "${counter}"; echo "Error: broken $(cat "${counter}")"`);
  await retry(run);
  assert.equal(read(run.state_file).waves.at(-1).verification_retry, true, "a changed failure retries again");
  await retry(run);
  const s = read(run.state_file);
  assert.equal(s.waves.at(-1).verification_attempts.length, 2);
  assert.equal(s.waves.at(-1).merge.deterministic_failure, undefined);
  assert.ok(s.tasks.some((t) => t.source === "verification"));
});

test("a repeated lost-database failure is not deterministic: both retries stay", async () => {
  const run = await build("lostdb", () => `echo "PDOException: SQLSTATE[HY000] [2002] php_network_getaddresses: getaddrinfo for as-spec-mysql failed: Name does not resolve"`);
  await retry(run);
  let s = read(run.state_file);
  assert.equal(s.waves.at(-1).verification_retry, true, "the same lost-database lines still get the second retry");
  assert.equal(s.waves.at(-1).merge.deterministic_failure, undefined);
  await retry(run);
  s = read(run.state_file);
  assert.equal(s.waves.at(-1).verification_attempts.length, 2);
});
