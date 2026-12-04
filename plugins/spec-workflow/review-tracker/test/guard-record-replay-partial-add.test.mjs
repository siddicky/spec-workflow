import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const fixtures = fileURLToPath(new URL("./fixtures/tlc/", import.meta.url));
const recorder = fileURLToPath(new URL(
  "../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url,
));

test("a worktree add error after creation leaves no checkout or registration", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".guard-replay-add-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const specs = path.join(repo, ".claude/specs");
  const model = path.join(specs, "demo.guards/KI-1");
  const tmp = path.join(root, "tmp");
  const checker = path.join(root, "checker.sh");
  const tracker = path.join(root, "tracker.json");
  const marker = path.join(root, "created-worktree");
  const replayMarker = path.join(root, "replay-ran");

  const env = { ...process.env };
  for (const key of [
    "NODE_OPTIONS", "NODE_TEST_CONTEXT", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE",
    "TLC_EVIDENCE_DIR", "GUARD_RECORD_NOW", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER",
  ]) delete env[key];
  Object.assign(env, {
    TMPDIR: tmp,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    TLC_CMD: checker,
    FAKE_FIXTURES: path.join(fixtures, "captured"),
    ADD_MARKER: marker,
    REPLAY_MARKER: replayMarker,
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
    replay: { argv: ["sh", "-c", 'printf ran > "$REPLAY_MARKER"; exit 1'] },
  }));
  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: head,
  }));
  fs.writeFileSync(checker, [
    "#!/bin/sh",
    "printf '%s\\n' 'Normal.cfg broken-violated' > replay.map",
    `exec sh ${JSON.stringify(path.join(fixtures, "fake-tlc.sh"))} "$@"`, "",
  ].join("\n"), { mode: 0o755 });

  const preload = path.join(root, "partial-add.mjs");
  fs.writeFileSync(preload, `
import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const spawn = cp.spawnSync;
cp.spawnSync = function (file, args, options) {
  const result = spawn.call(this, file, args, options);
  if (file !== "git" || args[0] !== "worktree" || args[1] !== "add" || result.status !== 0) {
    return result;
  }
  const target = fs.realpathSync(args.at(-2));
  const listing = spawn.call(this, file, ["worktree", "list", "--porcelain", "-z"], options);
  if (listing.status !== 0 || !listing.stdout.split("\\0").includes("worktree " + target)
      || !fs.existsSync(path.join(target, ".git"))) {
    throw new Error("fixture did not create a registered worktree");
  }
  fs.writeFileSync(process.env.ADD_MARKER, target);
  return { ...result, status: 1, stderr: "injected error after worktree creation\\n" };
};
syncBuiltinESMExports();
`);

  function record(args = [], extraEnv = {}) {
    const result = spawnSync(process.execPath, [
      recorder, specs, "demo", "KI-1", model, tracker, ...args,
    ], { cwd: repo, env: { ...env, ...extraEnv }, encoding: "utf8" });
    assert.equal(result.status, 2, result.stdout + result.stderr);
    const attempts = path.join(specs, "demo.guards.evidence/KI-1");
    const latest = fs.readdirSync(attempts).sort().at(-1);
    return JSON.parse(fs.readFileSync(path.join(attempts, latest, "result.json"), "utf8"));
  }

  const baseline = record();
  const result = record(["--run-replay"], {
    NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
  });
  const created = fs.readFileSync(marker, "utf8");
  assert.equal(path.dirname(created), tmp);
  assert.equal(fs.existsSync(replayMarker), false);
  assert.equal(result.outcome, baseline.outcome);
  assert.equal(result.reason, baseline.reason);
  assert.equal(result.replay.verdict, "inconclusive");
  assert.match(result.replay.why, /worktree add/);
  assert.deepEqual({
    directoryExists: fs.existsSync(created),
    registrations: git("worktree", "list", "--porcelain", "-z"),
  }, {
    directoryExists: false,
    registrations: before,
  });
});
