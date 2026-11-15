import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { collectDisputes } from "../bin/lane-iter.mjs";

const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "executor-recovery-"));
const sidecar = path.join(root, "disputes.json");
const pins = ["P-1.2"];
const save = (rows) => fs.writeFileSync(sidecar, JSON.stringify(rows));
const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log(`PASS: ${name}`); };
try {
  check("a missing sidecar preserves final-message disputes", () => {
    assert.deepEqual(collectDisputes(sidecar, "RED-DISPUTE P-1.2: final", pins).disputes,
      [{ pin: "P-1.2", reason: "final", source: "final_message" }]);
  });
  save([{ pin: "P-1.2", reason: "saved early" }]);
  check("a saved dispute survives an empty final message", () => assert.equal(collectDisputes(sidecar, "", pins).disputes[0].source, "sidecar"));
  check("the final message overrides the same pin", () => assert.equal(collectDisputes(sidecar, "RED-DISPUTE P-1.2: final", pins).disputes[0].reason, "final"));
  save([{ pin: "P-9.9", reason: "unknown" }, { pin: "P-1.2", reason: "" }, { pin: "P-1.2", reason: "x".repeat(601) }]);
  check("unknown pins and invalid reasons cannot request a ruling", () => {
    const r = collectDisputes(sidecar, "", pins); assert.equal(r.disputes.length, 0); assert.equal(r.dispute_errors.length, 3);
  });
  fs.writeFileSync(sidecar, "{");
  check("malformed JSON is a diagnostic, and does not hide a final dispute", () => {
    const r = collectDisputes(sidecar, "RED-DISPUTE P-1.2: final", pins); assert.equal(r.dispute_errors.length, 1); assert.equal(r.disputes.length, 1);
  });
  fs.writeFileSync(sidecar, " ".repeat(65537));
  check("oversized sidecars are rejected", () => assert.match(collectDisputes(sidecar, "", pins).dispute_errors[0], /65536/));
  save(Array.from({ length: 65 }, () => ({ pin: "P-1.2", reason: "reason" })));
  check("sidecars have a bounded entry count", () => assert.match(collectDisputes(sidecar, "", pins).dispute_errors[0], /64 disputes/));
  fs.rmSync(sidecar); fs.symlinkSync("missing-target", sidecar);
  check("a symlink is not a valid sidecar", () => assert.match(collectDisputes(sidecar, "", pins).dispute_errors[0], /regular file/));
  fs.rmSync(sidecar);

  git("init", "-q"); git("config", "user.email", "fixture@localhost"); git("config", "user.name", "Fixture");
  fs.mkdirSync(path.join(root, "tests"));
  fs.writeFileSync(path.join(root, "tests/pin.test.mjs"), "// P-1.2: pinned behavior\n");
  fs.writeFileSync(path.join(root, "source.txt"), "before\n");
  git("add", "."); git("-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const red = git("rev-parse", "HEAD");
  const prompt = path.join(root, "prompt.md"), checksFile = path.join(root, "checks.json");
  fs.writeFileSync(prompt, "Implement the step"); fs.writeFileSync(checksFile, '[{"cmd":"echo 1 passed"}]');
  const fake = path.join(root, "fake-cli");
  fs.writeFileSync(fake, '#!/bin/sh\ncat >/dev/null\nprintf \'[{"pin":"P-1.2","reason":"saved before timeout"}]\' > "$SPEC_RALPH_DISPUTES_FILE"\necho changed >> source.txt\nsleep 30\n');
  fs.chmodSync(fake, 0o755);
  let seq = 0;
  const run = (lane, override, stale = false) => {
    const n = ++seq, out = path.join(root, `out-${n}`), wt = path.join(root, `wt-${n}`);
    fs.mkdirSync(out);
    if (stale) fs.writeFileSync(path.join(out, "disputes.json"), '[{"pin":"P-1.2","reason":"stale"}]');
    const args = [path.join(rt, "bin/lane-iter.mjs"), "--repo", root, "--worktree", wt, "--branch", `lane-${n}`, "--base", red,
      "--prompt-file", prompt, "--checks-file", checksFile, "--out-dir", out, "--iter", "1", "--path-env", process.env.PATH,
      "--hooks-dir", path.join(root, "hooks"), "--executor-timeout-sec", "1", "--red-sha", red, "--red-base", red,
      "--red-files", '["tests/pin.test.mjs"]', "--pins", JSON.stringify(pins)];
    if (!override) args.push("--executor-lane", lane, "--executor", path.join(rt, `companions/${lane}/2.1.0/scripts/${lane}-companion.mjs`));
    const env = { ...process.env, CLAUDE_BIN: fake, CODEX_BIN: fake, CLAUDE_PLUGIN_STATE_DIR: path.join(root, "claude-state"), CODEX_PLUGIN_STATE_DIR: path.join(root, "codex-state") };
    delete env.SPEC_RALPH_EXECUTOR_CMD;
    if (override) env.SPEC_RALPH_EXECUTOR_CMD = override;
    const r = spawnSync(process.execPath, args, { env, encoding: "utf8", timeout: 25000 });
    assert.equal(r.status, 0, r.stderr || r.error?.message);
    return { result: JSON.parse(fs.readFileSync(path.join(out, "result.json"))), out };
  };
  for (const lane of ["claude", "codex"]) check(`${lane} inner timeout is typed and its saved dispute survives`, () => {
    const {result, out} = run(lane);
    assert.equal(result.executor_exit, 124); assert.equal(result.executor_timed_out, true);
    assert.equal(result.all_passed, true); assert.equal(result.disputes[0].source, "sidecar");
    assert.equal(fs.readFileSync(path.join(out, "executor.out"), "utf8"), "");
  });
  check("the supervisor timeout also preserves a saved dispute", () => {
    const r = run("claude", `printf '[{"pin":"P-1.2","reason":"saved"}]' > "$SPEC_RALPH_DISPUTES_FILE"; sleep 30`).result;
    assert.equal(r.executor_timed_out, true); assert.equal(r.disputes[0].reason, "saved");
  });
  check("a non-timeout failure stays distinct, and stale sidecars are cleared", () => {
    const r = run("claude", "exit 1", true).result;
    assert.equal(r.executor_exit, 1); assert.equal(r.executor_timed_out, false); assert.deepEqual(r.disputes, []);
  });
  console.log(`${checks} passed, 0 failed`);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
