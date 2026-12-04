import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const fixtures = fileURLToPath(new URL("./fixtures/tlc/", import.meta.url));
const recorder = fileURLToPath(new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url));

test("replay cleanup removes the registration even if the replay locked its worktree", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".guard-replay-locked-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const repo = path.join(root, "repo");
  const specs = path.join(repo, ".claude/specs");
  const model = path.join(specs, "demo.guards/KI-1");
  const tmp = path.join(root, "tmp");
  const marker = path.join(root, "locked.cwd");
  const checker = path.join(root, "checker.sh");
  const env = {
    ...process.env,
    TMPDIR: tmp,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    TLC_CMD: checker,
    FAKE_FIXTURES: path.join(fixtures, "captured"),
    REPLAY_REPO: repo,
    REPLAY_MARKER: marker,
  };
  for (const key of ["NODE_OPTIONS", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE",
    "TLC_EVIDENCE_DIR", "GUARD_RECORD_NOW", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER"]) {
    delete env[key];
  }

  function git(...args) {
    const child = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      cwd: repo, env, encoding: "utf8",
    });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout.trim();
  }

  fs.mkdirSync(tmp);
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(repo, "src/a.js"), "function f() {\n  return 1;\n}\n");
  fs.writeFileSync(path.join(specs, "demo.md"), "# Spec: demo\n> Status: APPROVED by user on 2026-12-01\n\nBody.\n");
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), [
    "# Known issues: demo", "",
    "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
    "|---|---|---|---|---|---|",
    "| KI-1 | plan F-001 | retry | duplicate charge | reuse the key | open |", "",
  ].join("\n"));
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "fixture");
  const head = git("rev-parse", "HEAD");
  const originalWorktrees = git("worktree", "list", "--porcelain");

  fs.mkdirSync(model, { recursive: true });
  for (const name of fs.readdirSync(path.join(fixtures, "checkout"))) {
    fs.copyFileSync(path.join(fixtures, "checkout", name), path.join(model, name));
  }
  fs.writeFileSync(path.join(model, "Coverage.json"), JSON.stringify({
    schema_version: 1,
    repos: { repo: { synced: head } },
    items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [1, 3] }],
    replay: { argv: ["sh", "-c", [
      'git -C "$REPLAY_REPO" worktree lock "$PWD" || exit 42',
      'pwd > "$REPLAY_MARKER" || exit 43',
      "echo 'replay: reproduced'",
      "exit 1",
    ].join("\n")] },
  }));
  const tracker = path.join(root, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: head,
  }));
  fs.writeFileSync(checker, [
    "#!/bin/sh",
    "printf '%s\\n' 'Normal.cfg broken-violated' > replay.map",
    `exec sh ${JSON.stringify(path.join(fixtures, "fake-tlc.sh"))} "$@"`, "",
  ].join("\n"), { mode: 0o755 });

  function record(...extraArgs) {
    const child = spawnSync(process.execPath, [recorder, specs, "demo", "KI-1", model, tracker, ...extraArgs], {
      cwd: repo, env, encoding: "utf8",
    });
    assert.equal(child.status, 2, child.stdout + child.stderr);
    const attempts = path.join(specs, "demo.guards.evidence/KI-1");
    return JSON.parse(fs.readFileSync(path.join(attempts, fs.readdirSync(attempts).sort().at(-1), "result.json"), "utf8"));
  }

  const baseline = record();
  const result = record("--run-replay");
  const replayCwd = fs.readFileSync(marker, "utf8").trim();
  assert.equal(path.dirname(replayCwd), tmp);
  assert.equal(result.replay.exit, 1);
  assert.equal(result.outcome, baseline.outcome);
  assert.equal(result.reason, baseline.reason);
  assert.equal(fs.existsSync(replayCwd), false);
  assert.equal(git("worktree", "list", "--porcelain"), originalWorktrees);
});
