import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const fixtures = fileURLToPath(new URL("./fixtures/tlc/", import.meta.url));
const recorder = fileURLToPath(new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url));

test("replay cleanup recovers after transient Git and filesystem errors", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".guard-replay-retry-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const repo = path.join(root, "repo");
  const specs = path.join(repo, ".claude/specs");
  const model = path.join(specs, "demo.guards/KI-1");
  const tmp = path.join(root, "tmp");
  const marker = path.join(root, "faults");
  const cwdFile = path.join(root, "replay.cwd");
  const checker = path.join(root, "checker.sh");
  const env = {
    ...process.env, TMPDIR: tmp, TLC_CMD: checker,
    FAKE_FIXTURES: path.join(fixtures, "captured"),
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
    REPLAY_CWD: cwdFile, REPLAY_FAULTS: marker,
  };
  for (const key of ["NODE_OPTIONS", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE",
    "TLC_EVIDENCE_DIR", "GUARD_RECORD_NOW", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER"]) {
    delete env[key];
  }
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd: repo, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };

  fs.mkdirSync(tmp);
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(repo, "a.js"), "function f() { return 1; }\n");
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
    items: [{ repo: "repo", path: "a.js", symbol: "f", definition: "^function f\\(", lines: [1, 1] }],
    replay: { argv: ["sh", "-c", "pwd > \"$REPLAY_CWD\"; echo 'replay: reproduced'; exit 1"] },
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

  const preload = path.join(root, "cleanup-errors.mjs");
  fs.writeFileSync(preload, `
import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const spawn = cp.spawnSync;
const rm = fs.rmSync;
let target;
let deletionFailed = false;
cp.spawnSync = function (file, args, options) {
  if (!target && file === "git" && args[0] === "worktree" && args[1] === "remove") {
    target = args.at(-1);
    fs.appendFileSync(process.env.REPLAY_FAULTS, "git\\n");
    throw new Error("transient Git removal error");
  }
  return spawn.call(this, file, args, options);
};
fs.rmSync = function (file, options) {
  if (target && file === target && !deletionFailed) {
    deletionFailed = true;
    fs.appendFileSync(process.env.REPLAY_FAULTS, "fs\\n");
    throw Object.assign(new Error("transient filesystem removal error"), { code: "EBUSY" });
  }
  return rm.call(this, file, options);
};
syncBuiltinESMExports();
`);

  function record(args, extraEnv = {}) {
    const child = spawnSync(process.execPath, [recorder, specs, "demo", "KI-1", model, tracker, ...args],
      { cwd: repo, env: { ...env, ...extraEnv }, encoding: "utf8" });
    assert.equal(child.status, 2, child.stdout + child.stderr);
    const attempts = path.join(specs, "demo.guards.evidence/KI-1");
    const latest = fs.readdirSync(attempts).sort().at(-1);
    return JSON.parse(fs.readFileSync(path.join(attempts, latest, "result.json"), "utf8"));
  }

  const baseline = record([]);
  const result = record(["--run-replay"], { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` });
  const replayCwd = fs.readFileSync(cwdFile, "utf8").trim();
  assert.equal(path.dirname(replayCwd), tmp);
  assert.equal(fs.readFileSync(marker, "utf8"), "git\nfs\n");
  assert.equal(result.outcome, baseline.outcome);
  assert.equal(result.reason, baseline.reason);
  assert.equal(result.replay.exit, 1);
  assert.equal(result.replay.verdict, "inconclusive");
  assert.match(result.replay.why, /^worktree remove failed:/);
  assert.deepEqual({
    directoryExists: fs.existsSync(replayCwd),
    worktrees: git("worktree", "list", "--porcelain"),
  }, {
    directoryExists: false,
    worktrees: originalWorktrees,
  });
});
