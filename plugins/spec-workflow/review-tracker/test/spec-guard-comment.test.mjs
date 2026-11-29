import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const fixtures = fileURLToPath(new URL("./fixtures/tlc/", import.meta.url));
const record = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);

const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
    },
  });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

// The sandbox root holds repo/ (a git repository: commit A the build head, commit B the checkout HEAD, with
// .claude/specs/ holding the known-issues file and demo.guards/KI-1/) and outside/ (the tracker JSON and TMPDIR).
test("a guard through a custom checker records only the active invariant in Normal.cfg, and is blocked as unpinned", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-comment-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const outside = path.join(root, "outside");
  const specs = path.join(repo, ".claude/specs");
  const model = path.join(specs, "demo.guards", "KI-1");
  fs.mkdirSync(path.join(outside, "tmp"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(model, { recursive: true });
  fs.writeFileSync(path.join(repo, "src/app.txt"), "one\n");
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), [
    "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
    "|---|---|---|---|---|---|",
    "| KI-1 | plan F-001 | retry | double charge | reuse the key | open |",
    "",
  ].join("\n"));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "A");
  const buildHead = git(repo, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(repo, "src/app.txt"), "two\n");
  git(repo, "commit", "-q", "-am", "B");

  fs.cpSync(path.join(fixtures, "checkout"), model, { recursive: true });
  fs.appendFileSync(
    path.join(model, "Normal.cfg"),
    "\n(* A candidate rule for a later check\nINVARIANT FutureRule\n*)\n",
  );
  const replay = path.join(outside, "replay.map");
  fs.writeFileSync(replay, "Normal.cfg pass-normal\nWitness.cfg witness-reached\nBroken.cfg broken-violated\n");
  const checker = path.join(outside, "checker.sh");
  fs.writeFileSync(
    checker,
    `#!/bin/sh\ncp "$REPLAY_MAP" replay.map\nexec ${JSON.stringify(path.join(fixtures, "fake-tlc.sh"))} "$@"\n`,
    { mode: 0o755 },
  );
  const tracker = path.join(outside, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement",
    slug: "demo",
    status: "closed",
    outcome: "complete",
    repo,
    final_head: buildHead,
  }));
  const kiBefore = fs.readFileSync(path.join(specs, "demo.known-issues.md"), "utf8");

  const env = {
    ...process.env,
    TMPDIR: path.join(outside, "tmp"),
    TLC_CMD: checker,
    REPLAY_MAP: replay,
    FAKE_FIXTURES: path.join(fixtures, "captured"),
  };
  for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
  const run = spawnSync(process.execPath, [record, specs, "demo", "KI-1", model, tracker], { encoding: "utf8", env });
  // a custom checker is never credited: the credited pass section is P-9.1 (tlc-live.sh), the recorded rule text P-12.4 and P-12.6
  assert.equal(run.status, 2, run.stderr);
  const evidence = path.join(specs, "demo.guards.evidence", "KI-1");
  const [attempt] = fs.readdirSync(evidence);
  const result = JSON.parse(fs.readFileSync(path.join(evidence, attempt, "result.json"), "utf8"));
  assert.equal(result.outcome, "blocked");
  assert.equal(result.reason, "unpinned checker");
  // the blocked attempt's section carries the recorded rule, comments skipped, and the Status stays `open`
  const guards = fs.readFileSync(path.join(specs, "demo.guards.md"), "utf8");
  assert.match(guards, /^- Current result: blocked$/m);
  assert.match(guards, /^- Rule: AtMostOneCharge: AtMostOneCharge == charges <= 1$/m);
  assert.doesNotMatch(guards, /FutureRule/);
  assert.equal(fs.readFileSync(path.join(specs, "demo.known-issues.md"), "utf8"), kiBefore);
  // the recorded rule is the active invariant only
  assert.equal(result.rule_text.length, 1);
  assert.match(result.rule_text[0], /^AtMostOneCharge/);
  assert.doesNotMatch(JSON.stringify(result.rule_text), /FutureRule/);
  assert.deepEqual(result.property.rules.map((r) => r.name), ["AtMostOneCharge"]);
});
