// A reproduction is never judged by a host runtime that is not the recipe's (4K build i-b4fa6e0a, artist-studio, T-1 iter 3:
// R-6 `PATH=vendor/bin:$PATH ... phpunit ...` ran on the Mac's PHP 7.4.33 and died with "This version of PHPUnit requires
// PHP >= 8.4.1" before any test, was recorded as a failed check, and failed every later iteration; it passed in the container).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { reproCannotStart } from "../bin/lane-iter.mjs";
import { infrastructureFailure } from "../bin/check-delta.mjs";
import { hostReproSkipped, registerImplTools } from "../server/impl.mjs";

const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PHP_REFUSAL = "This version of PHPUnit requires PHP >= 8.4.1.\nYou are using PHP 7.4.33 (/opt/homebrew/bin/php).";

// The real lane-iter over a repo whose verified reproduction R-6 is a script that prints `output` and exits `exit`.
function laneWith(t, { judge, output, exit }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-repro-runner-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  fs.mkdirSync(path.join(repo, "tests"), { recursive: true });
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "fixture@localhost");
  git(repo, "config", "user.name", "Fixture");
  const marker = path.join(root, "repro-ran");
  const script = `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nprintf '%s\\n' ${JSON.stringify(output)}\nexit ${exit}\n`;
  fs.writeFileSync(path.join(repo, "tests/ReproTest.sh"), script);
  fs.writeFileSync(path.join(repo, "README.md"), "fixture\n");
  git(repo, "add", "-A");
  git(repo, "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const prompt = path.join(root, "prompt.md");
  fs.writeFileSync(prompt, "Implement the step\n");
  const checksFile = path.join(root, "checks.json");
  fs.writeFileSync(checksFile, JSON.stringify([{ ac: "AC-1", cmd: "true", check_kind: "static_assertion" }]));
  const reprosFile = path.join(root, "repros.json");
  fs.writeFileSync(reprosFile, JSON.stringify({ ...(judge ? { judge } : {}), repros: [{
    id: "R-6", file: "tests/ReproTest.sh", cmd: "sh tests/ReproTest.sh", behaviour: "times out the budget lookup", status: "verified",
  }] }));
  const out = path.join(root, "out"), wt = path.join(root, "wt");
  fs.mkdirSync(out);
  const args = [path.join(rt, "bin/lane-iter.mjs"), "--repo", repo, "--worktree", wt, "--branch", "lane-1", "--base", "main",
    "--prompt-file", prompt, "--checks-file", checksFile, "--repros-file", reprosFile, "--out-dir", out, "--iter", "1",
    "--path-env", process.env.PATH, "--hooks-dir", path.join(rt, "hooks/no-push")];
  const r = spawnSync(process.execPath, args, { env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: "printf 'y\\n' > src.txt" }, encoding: "utf8", timeout: 60000 });
  assert.equal(r.status, 0, r.stderr || r.error?.message);
  const effective = path.join(out, "prompt.effective.md");
  return {
    result: JSON.parse(fs.readFileSync(path.join(out, "result.json"), "utf8")),
    prompt: fs.existsSync(effective) ? fs.readFileSync(effective, "utf8") : "",
    ran: fs.existsSync(marker),
  };
}

test("a run whose reproductions are judged in the container never runs them on the host", (t) => {
  const { result, prompt, ran } = laneWith(t, { judge: "container", output: PHP_REFUSAL, exit: 1 });
  assert.equal(ran, false, "the reproduction command did not run on the host");
  assert.equal(result.checks.some((c) => c.repro), false, "no host row for R-6");
  assert.equal(result.all_passed, true);
  assert.match(prompt, /R-6[\s\S]*now: judged in the container/);
});

test("a host reproduction whose runtime refuses to start it is blocked, not a failed check", (t) => {
  const { result, ran } = laneWith(t, { judge: "host", output: PHP_REFUSAL, exit: 1 });
  assert.equal(ran, true);
  const row = result.checks.find((c) => c.repro === "R-6");
  assert.equal(row.execution_status, "did_not_run");
  assert.match(row.blocked, /runtime refused to start it \("This version of PHPUnit requires PHP >= 8\.4\.1/);
  assert.equal(result.all_passed, true, "a blocked reproduction does not fail the iteration's host checks");
});

test("a host reproduction that really fails is still a failed check (an older repros file is judged on the host)", (t) => {
  const { result } = laneWith(t, { judge: undefined, output: "FAILED tests/ReproTest.sh::test_budget - AssertionError: expected 10 got 30", exit: 1 });
  const row = result.checks.find((c) => c.repro === "R-6");
  assert.equal(row.blocked, undefined);
  assert.equal(row.exit, 1);
  assert.equal(result.all_passed, false);
});

test("cannot-start detection: wrong runtime, missing binary, bad interpreter; a test failure is not one", () => {
  assert.match(reproCannotStart({ exit: 1 }, PHP_REFUSAL), /runtime refused/);
  assert.match(reproCannotStart({ exit: 255 }, "Composer detected issues in your platform: Your Composer dependencies require a PHP version \">= 8.4.0\"."), /runtime refused/);
  assert.match(reproCannotStart({ exit: 127 }, "sh: phpunit: command not found"), /could not start \(exit 127\)/);
  assert.match(reproCannotStart({ exit: 126 }, "sh: ./vendor/bin/phpunit: Permission denied"), /exit 126/);
  assert.match(reproCannotStart({ exit: 1 }, "/usr/bin/env: bad interpreter: No such file or directory"), /runtime refused/);
  assert.equal(reproCannotStart({ exit: 1 }, "FAILURES!\nTests: 3, Assertions: 4, Failures: 1."), null);
  assert.equal(reproCannotStart({ exit: 0 }, PHP_REFUSAL), null);
  assert.equal(reproCannotStart({ exit: 1, timed_out: true }, PHP_REFUSAL), null);
  // the container classifier and checkResult read it as an infrastructure failure too
  assert.equal(infrastructureFailure(PHP_REFUSAL), true);
  assert.equal(infrastructureFailure("Tests: 3, Assertions: 4, Failures: 1."), false);
});

test("the tracker skips blocked host reproduction rows, and every host run when reproductions are judged in the container", () => {
  const ran = { repro: "R-6", exit: 1, execution_status: "ran" };
  const blocked = { ...ran, blocked: "the command could not start (exit 127)" };
  const deleted = { repro: "R-6", exit: 1, non_run: "the reproduction file tests/x was deleted" };
  assert.equal(hostReproSkipped({}, ran), false);
  assert.equal(hostReproSkipped({}, blocked), true);
  assert.equal(hostReproSkipped({ repro_container: { on: true } }, ran), true);
  assert.equal(hostReproSkipped({ repro_container: { on: true } }, deleted), false, "a deleted reproduction still fails");
  assert.equal(hostReproSkipped({ repro_container: { on: true } }, { ac: "AC-1", exit: 1 }), false, "a plan check is never skipped");
});

test("record_lane_iteration: a blocked reproduction returns the task to routing with the reason, not a failed check", async (t) => {
  const HEAD = "1".repeat(40), NEXT = "2".repeat(40);
  const outDir = "/fixture/lane-1/iter-1";
  const check = { ac: "AC-1", cmd: "true" };
  let state = {
    run_id: "fixture", repo: "/fixture", handover: 1, wave: 1, lane_iter_cap: 3, waves: [{ n: 1, base_sha: "0".repeat(40) }], merge_checks: [],
    tasks: [{ id: "T-1", status: "active", local_checks: [check], history: [], notes: [] }],
    lanes: [{ id: "L-1", task_id: "T-1", branch: "lane-1", wave: 1, status: "running", iterations: 0, current_iter: 1, out_dir: outDir, history: [] }],
  };
  const result = { iter: 1, executor_exit: 0, committed: true, base_sha: HEAD, head_sha: NEXT, changed_files: ["src.txt"], all_passed: true, checks: [
    { ...check, exit: 0 },
    { ac: "repro R-6", cmd: "PATH=vendor/bin:$PATH phpunit tests/Unit/X.php", repro: "R-6", exit: 1, execution_status: "did_not_run", acceptance_valid: false,
      blocked: "the command's runtime refused to start it (\"This version of PHPUnit requires PHP >= 8.4.1\")" },
  ] };
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...o) => file === `${outDir}/result.json` ? JSON.stringify(result) : read(file, ...o));
  const tools = {};
  registerImplTools(tools, {
    ToolError: class extends Error {}, loadRun: () => structuredClone(state), saveRun: (next) => { state = structuredClone(next); },
    requireOpen() {}, requireString: (v) => v, nowIso: () => "2026-01-01T00:00:00.000Z", pushEvent() {}, git: () => NEXT,
  });
  const answer = await tools.record_lane_iteration.run({ run_id: "fixture", lane_id: "L-1", jev: false, jev_skip_reason: "fixture" });
  assert.equal(answer.lane_status, "returned", "never attested with the reproduction unrun");
  assert.equal(answer.task_status, "returned");
  assert.deepEqual(answer.failing, [], "not recorded as a failed check");
  assert.equal(answer.repro_blocked[0].id, "R-6");
  assert.match(answer.next, /reproduction R-6 could not start on the host .*This version of PHPUnit requires PHP >= 8\.4\.1/);
  assert.equal(state.lanes[0].history.at(-1).repro_blocked[0].id, "R-6");
});

test("wave-merge runs every merge row on the host except container_only ones, keeping manifest order", async () => {
  const { runMergeList } = await import("../bin/wave-merge.mjs");
  const launched = [];
  const rows = await runMergeList([{ ac: "AC-1", cmd: "a" }, { ac: null, cmd: "phpunit x", repro: "T-1/R-6", container_only: true }, { ac: "AC-2", cmd: "b" }],
    async (list) => list.map((c) => { launched.push(c.cmd); return { ...c, exit: 1 }; }));
  assert.deepEqual(launched, ["a", "b"]);
  assert.deepEqual(rows.map((r) => [r.cmd, r.exit, r.host_skipped ?? null]), [["a", 1, null], ["phpunit x", 0, "judged in the container"], ["b", 1, null]]);
});
