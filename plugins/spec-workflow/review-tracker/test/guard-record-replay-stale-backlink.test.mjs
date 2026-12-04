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

test("cleanup preserves unrelated files at a stale registered path", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".guard-replay-stale-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const specs = path.join(repo, ".claude/specs");
  const model = path.join(specs, "demo.guards/KI-1");
  const tmp = path.join(root, "tmp");
  const moved = path.join(tmp, "moved");
  const unrelated = path.join(root, "unrelated");
  const marker = path.join(root, "original-path");
  const tracker = path.join(root, "tracker.json");
  const checker = path.join(root, "checker.sh");

  const env = { ...process.env };
  for (const key of [
    "NODE_OPTIONS", "NODE_TEST_CONTEXT", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE",
    "TLC_EVIDENCE_DIR", "GUARD_RECORD_NOW", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER",
  ]) delete env[key];
  Object.assign(env, {
    TMPDIR: tmp, TLC_CMD: checker, FAKE_FIXTURES: path.join(fixtures, "captured"),
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
    REPLAY_MOVED: moved, REPLAY_UNRELATED: unrelated, REPLAY_MARKER: marker,
  });

  function git(...args) {
    const result = spawnSync("git", [
      "-c", "user.name=Test", "-c", "user.email=test@example.com",
      "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
    ], { cwd: repo, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }

  fs.mkdirSync(tmp);
  fs.mkdirSync(unrelated);
  fs.writeFileSync(path.join(unrelated, "notes.txt"), "unsaved work\n");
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
  const before = git("worktree", "list", "--porcelain", "-z");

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
      'mv "$original" "$REPLAY_MOVED"',
      'mv "$REPLAY_UNRELATED" "$original"',
      'printf "%s" "$original" > "$REPLAY_MARKER"',
      "echo 'replay: reproduced'",
      "exit 1",
    ].join("\n")] },
  }));
  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: head,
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
  const formerPath = fs.readFileSync(marker, "utf8");
  assert.equal(path.dirname(formerPath), tmp);
  const notes = path.join(formerPath, "notes.txt");
  assert.deepEqual({
    notes: fs.existsSync(notes) ? fs.readFileSync(notes, "utf8") : null,
    movedCheckoutExists: fs.existsSync(moved),
    registrations: git("worktree", "list", "--porcelain", "-z"),
  }, {
    notes: "unsaved work\n",
    movedCheckoutExists: false,
    registrations: before,
  });
});
