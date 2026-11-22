import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";

// Executor timeout recovery: a companion that times out (exit 124), a supervisor timeout and a plain failure each come back
// as a typed result.json from the real lane-iter runner; the work the executor committed before the timeout is checked.
const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "executor-recovery-"));
const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log(`PASS: ${name}`); };
try {
  git("init", "-q"); git("config", "user.email", "fixture@localhost"); git("config", "user.name", "Fixture");
  fs.writeFileSync(path.join(root, "source.txt"), "before\n");
  git("add", "."); git("-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  const prompt = path.join(root, "prompt.md"), checksFile = path.join(root, "checks.json");
  fs.writeFileSync(prompt, "Implement the step"); fs.writeFileSync(checksFile, '[{"cmd":"echo 1 passed"}]');
  const fake = path.join(root, "fake-cli");
  fs.writeFileSync(fake, "#!/bin/sh\ncat >/dev/null\necho changed >> source.txt\nsleep 30\n");
  fs.chmodSync(fake, 0o755);
  let seq = 0;
  const run = (lane, override) => {
    const n = ++seq, out = path.join(root, `out-${n}`), wt = path.join(root, `wt-${n}`);
    fs.mkdirSync(out);
    const args = [path.join(rt, "bin/lane-iter.mjs"), "--repo", root, "--worktree", wt, "--branch", `lane-${n}`, "--base", base,
      "--prompt-file", prompt, "--checks-file", checksFile, "--out-dir", out, "--iter", "1", "--path-env", process.env.PATH,
      "--hooks-dir", path.join(root, "hooks"), "--executor-timeout-sec", "1"];
    if (!override) args.push("--executor-lane", lane, "--executor", path.join(rt, `companions/${lane}/2.1.0/scripts/${lane}-companion.mjs`));
    const env = { ...process.env, CLAUDE_BIN: fake, CODEX_BIN: fake, CLAUDE_PLUGIN_STATE_DIR: path.join(root, "claude-state"), CODEX_PLUGIN_STATE_DIR: path.join(root, "codex-state") };
    delete env.SPEC_RALPH_EXECUTOR_CMD;
    if (override) env.SPEC_RALPH_EXECUTOR_CMD = override;
    const r = spawnSync(process.execPath, args, { env, encoding: "utf8", timeout: 25000 });
    assert.equal(r.status, 0, r.stderr || r.error?.message);
    return { result: JSON.parse(fs.readFileSync(path.join(out, "result.json"))), out };
  };
  for (const lane of ["claude", "codex"]) check(`${lane} inner timeout is typed and the work it committed survives`, () => {
    const { result, out } = run(lane);
    assert.equal(result.executor_exit, 124); assert.equal(result.executor_timed_out, true);
    assert.equal(result.all_passed, true); assert.equal(result.committed, true);
    assert.equal(fs.readFileSync(path.join(out, "executor.out"), "utf8"), "");
  });
  check("the supervisor timeout is typed too", () => {
    const r = run("claude", "echo changed >> source.txt; sleep 30").result;
    assert.equal(r.executor_timed_out, true); assert.equal(r.committed, true);
  });
  check("a non-timeout failure stays distinct", () => {
    const r = run("claude", "exit 1").result;
    assert.equal(r.executor_exit, 1); assert.equal(r.executor_timed_out, false);
  });
  check("a lane-iter result carries no dispute or red field", () => {
    const r = run("claude", "exit 0").result;
    for (const k of ["disputes", "dispute_errors", "red_tests_changed", "pins_found", "phase"]) assert.equal(k in r, false, k);
  });
  console.log(`${checks} passed, 0 failed`);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
