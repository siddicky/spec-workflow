import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const fixtures = fileURLToPath(new URL("./fixtures/tlc/", import.meta.url));
const recorder = fileURLToPath(new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url));

test("a thrown worktree remove error preserves the attempt and cleans up the replay", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".guard-replay-remove-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const tmp = path.join(root, "tmp");
  const specs = path.join(repo, ".claude/specs");
  const model = path.join(specs, "demo.guards/KI-1");
  const env = { ...process.env, TMPDIR: tmp, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  for (const key of ["NODE_OPTIONS", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "TLC_EVIDENCE_DIR", "GUARD_RECORD_NOW"]) {
    delete env[key];
  }
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      cwd: repo, env, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };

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

  fs.mkdirSync(model, { recursive: true });
  for (const name of fs.readdirSync(path.join(fixtures, "checkout"))) {
    fs.copyFileSync(path.join(fixtures, "checkout", name), path.join(model, name));
  }
  fs.writeFileSync(path.join(model, "Coverage.json"), JSON.stringify({
    schema_version: 1,
    repos: { repo: { synced: head } },
    items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [1, 3] }],
    replay: { argv: ["sh", "-c", "pwd > \"$REPLAY_CWD\"; echo 'replay: reproduced'; exit 1"] },
  }));
  const tracker = path.join(root, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: head,
  }));

  env.REPLAY_CWD = path.join(root, "replay.cwd");
  env.REMOVE_MARKER = path.join(root, "remove.called");
  env.REPLAY_MAP = path.join(root, "replay.map");
  env.FAKE_FIXTURES = path.join(fixtures, "captured");
  env.TLC_CMD = path.join(root, "checker.sh");
  fs.writeFileSync(env.REPLAY_MAP, "Normal.cfg broken-violated\n");
  fs.writeFileSync(env.TLC_CMD, [
    "#!/bin/sh",
    'cp "$REPLAY_MAP" replay.map',
    `exec ${JSON.stringify(path.join(fixtures, "fake-tlc.sh"))} "$@"`,
    "",
  ].join("\n"), { mode: 0o755 });

  const preload = path.join(root, "remove-error.mjs");
  fs.writeFileSync(preload, `
import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const original = cp.spawnSync;
let injected = false;
cp.spawnSync = function (file, args, options) {
  if (!injected && file === "git" && args[0] === "worktree" && args[1] === "remove") {
    injected = true;
    fs.writeFileSync(process.env.REMOVE_MARKER, args.at(-1));
    throw new Error("injected worktree remove exception");
  }
  return original.call(this, file, args, options);
};
syncBuiltinESMExports();
`);

  const record = (extraArgs, extraEnv) => {
    const child = spawnSync(process.execPath, [recorder, specs, "demo", "KI-1", model, tracker, ...extraArgs], {
      cwd: repo, env: { ...env, ...extraEnv }, encoding: "utf8",
    });
    assert.equal(child.status, 2, child.stdout + child.stderr);
    const evidence = path.join(specs, "demo.guards.evidence/KI-1");
    const attempt = fs.readdirSync(evidence).sort().at(-1);
    return JSON.parse(fs.readFileSync(path.join(evidence, attempt, "result.json"), "utf8"));
  };

  const baseline = record([], {});
  assert.equal(baseline.reason, "unpinned checker");
  const result = record(["--run-replay"], { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` });
  const replayCwd = fs.readFileSync(env.REPLAY_CWD, "utf8").trim();
  assert.equal(fs.readFileSync(env.REMOVE_MARKER, "utf8"), replayCwd);

  assert.deepEqual({
    outcome: result.outcome,
    reason: result.reason,
    verdict: result.replay?.verdict,
    removeErrorRecorded: /worktree remove/.test(result.replay?.why ?? ""),
    worktreeExists: fs.existsSync(replayCwd),
    registrations: git("worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")).length,
  }, {
    outcome: baseline.outcome,
    reason: baseline.reason,
    verdict: "inconclusive",
    removeErrorRecorded: true,
    worktreeExists: false,
    registrations: 1,
  });
});
