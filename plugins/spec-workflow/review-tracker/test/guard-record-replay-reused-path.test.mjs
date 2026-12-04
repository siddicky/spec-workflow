import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const fixtures = fileURLToPath(new URL("./fixtures/tlc/", import.meta.url));
const recorder = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);

test("replay cleanup preserves a different worktree at the former replay path", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".guard-replay-reused-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const tmp = path.join(root, "tmp");
  const moved = path.join(tmp, "moved");
  const marker = path.join(root, "replacement-created");
  const specs = path.join(repo, ".claude/specs");
  const model = path.join(specs, "demo.guards/KI-1");
  const checker = path.join(root, "checker.sh");
  const tracker = path.join(root, "tracker.json");
  const env = { ...process.env };
  for (const key of [
    "NODE_OPTIONS", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE",
    "TLC_EVIDENCE_DIR", "GUARD_RECORD_NOW", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER",
  ]) delete env[key];
  Object.assign(env, {
    TMPDIR: tmp, TLC_CMD: checker, FAKE_FIXTURES: path.join(fixtures, "captured"),
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
    REPLAY_REPO: repo, REPLAY_DEST: moved, REPLAY_MARKER: marker,
  });

  function git(...args) {
    const child = spawnSync("git", [
      "-c", "user.name=Test", "-c", "user.email=test@example.com",
      "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
    ], { cwd: repo, env, encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout;
  }

  fs.mkdirSync(tmp);
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(repo, "a.js"), "function f() { return 1; }\n");
  fs.writeFileSync(path.join(specs, "demo.md"),
    "# Spec: demo\n> Status: APPROVED by user on 2026-12-01\n\nBody.\n");
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), [
    "# Known issues: demo", "",
    "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
    "|---|---|---|---|---|---|",
    "| KI-1 | plan F-001 | retry | duplicate charge | reuse the key | open |", "",
  ].join("\n"));
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "fixture");
  const head = git("rev-parse", "HEAD").trim();
  env.REPLAY_HEAD = head;

  fs.mkdirSync(model, { recursive: true });
  const checkout = path.join(fixtures, "checkout");
  for (const name of fs.readdirSync(checkout)) {
    fs.copyFileSync(path.join(checkout, name), path.join(model, name));
  }
  fs.writeFileSync(path.join(model, "Coverage.json"), JSON.stringify({
    schema_version: 1,
    repos: { repo: { synced: head } },
    items: [{ repo: "repo", path: "a.js", symbol: "f", definition: "^function f\\(", lines: [1, 1] }],
    replay: { argv: ["sh", "-c", [
      "set -e",
      "original=$(pwd -P)",
      'cd "$REPLAY_REPO"',
      'git worktree move "$original" "$REPLAY_DEST"',
      'git worktree add --detach "$original" "$REPLAY_HEAD"',
      'printf "%s" "unsaved work" > "$original/unsaved.txt"',
      'printf "%s" "$original" > "$REPLAY_MARKER"',
      "echo 'replay: reproduced'",
      "exit 1",
    ].join("\n")] },
  }));
  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement", slug: "demo", status: "closed",
    outcome: "complete", repo, final_head: head,
  }));
  fs.writeFileSync(checker, [
    "#!/bin/sh",
    "printf '%s\\n' 'Normal.cfg broken-violated' > replay.map",
    `exec sh ${JSON.stringify(path.join(fixtures, "fake-tlc.sh"))} "$@"`, "",
  ].join("\n"), { mode: 0o755 });

  const child = spawnSync(process.execPath, [
    recorder, specs, "demo", "KI-1", model, tracker, "--run-replay",
  ], { cwd: repo, env, encoding: "utf8" });
  assert.equal(child.status, 2, child.stdout + child.stderr);
  assert.ok(fs.existsSync(marker), "replay moved its own worktree and created the replacement");
  const original = fs.readFileSync(marker, "utf8");
  const registrations = git("worktree", "list", "--porcelain", "-z").split("\0");
  assert.equal(fs.existsSync(moved), false, "the moved replay directory was cleaned up");
  assert.ok(!registrations.includes(`worktree ${moved}`));
  assert.ok(registrations.includes(`worktree ${original}`), "replacement stays registered");
  assert.equal(fs.readFileSync(path.join(original, "unsaved.txt"), "utf8"), "unsaved work");
});
