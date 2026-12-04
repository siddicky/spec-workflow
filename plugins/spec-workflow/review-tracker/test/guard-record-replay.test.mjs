// guard-record.mjs, counterexample replay and review (guard-lifecycle-2 step 6, AC-6, pins P-6.1 to P-6.11).
//
// Sandbox (under os.tmpdir()): <root>/repo is a git repository (commit C holds src/a.js with 5 lines and src/old.js with 3, plus the
// spec and the known-issues file; the checkout HEAD is a child of C that appends 3 comment lines to src/a.js and deletes src/old.js).
// <root>/outside holds the tracker, the checker wrapper (the fake TLC, replaying broken-violated.out as the Normal.cfg run, so the
// runner prints VIOLATED), the replay scripts and TMPDIR. The fake checker is never pinned, so every attempt is `blocked` with
// `unpinned checker`: the replay and the review are judged on the stored result.json and the written section.
//
// Expected values come from the plan's pins and from the captured TLC output the test reads (State lines), never from the recorder.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderSection } from "../../skills/spec-guard/scripts/guard-record.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.join(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
const FX = path.join(TD, "fixtures/tlc");
const CAPTURED = path.join(FX, "captured");
const VIOLATED_OUT = fs.readFileSync(path.join(CAPTURED, "broken-violated.out"), "utf8");

// the trace of the captured output: State 1 is the initial one, the others are the steps a review names
const ACTIONS = [...VIOLATED_OUT.matchAll(/^State (\d+): <(\w+)/gm)].map((m) => m[2]).slice(1);

const A_JS = ["// module a", "// helpers below", "function f() {", "  state.status = 1;", "}", ""].join("\n");
const OLD_JS = ["// old 1", "// old 2", "// old 3", ""].join("\n");
const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => `| KI-${n} | plan F-01${n} | a retry ${n} | two charges | send the same key | open |`),
  "",
].join("\n");

const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

const WRAPPER = (log) => `#!/bin/sh
printf 'call %s\\n' "$*" >> ${JSON.stringify(log)}
cp "$REPLAY_MAP" replay.map
exec ${JSON.stringify(path.join(FX, "fake-tlc.sh"))} "$@"
`;

// a review table for the given trace actions; `rows` overrides a row by its 1-based number
const review = ({ actions = ACTIONS, verdicts = {}, notes = {}, codes = {}, notModeled = "Not modeled: the provider's clock", bounds = "Bounds: two attempts, one purchase" } = {}) => [
  "# Counterexample review",
  "| Step | Action | Code | Verdict | Note |",
  "|---|---|---|---|---|",
  ...actions.map((a, k) => `| ${k + 1} | ${a} | \`${codes[k + 1] ?? `src/a.js:${(k % 5) + 1}`}\` | ${verdicts[k + 1] ?? "Model artifact"} | ${notes[k + 1] ?? ""} |`),
  ...(notModeled ? [notModeled] : []),
  ...(bounds ? [bounds] : []),
  "",
].join("\n");
// a valid review: one Real bug (row 2), one Unverified with a note (row 3), the rest Model artifact
const VALID = () => review({ verdicts: { 2: "Real bug", 3: "Unverified" }, notes: { 2: "the handler charges twice", 3: "needs a provider log" } });

function sandbox(t, { actions = ACTIONS, normalOut = null } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-record-replay-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const outside = path.join(root, "outside");
  const specs = path.join(repo, ".claude/specs");
  const tmp = path.join(outside, "tmp");
  fs.mkdirSync(tmp, { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(repo, "src/a.js"), A_JS);
  fs.writeFileSync(path.join(repo, "src/old.js"), OLD_JS);
  fs.writeFileSync(path.join(specs, "demo.md"), "# Spec: demo\n> Status: APPROVED by user on 2026-12-01\n\nBody.\n");
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), KI_FILE);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "C");
  const C = git(repo, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(repo, "src/a.js"), `${A_JS}// later 1\n// later 2\n// later 3\n`);
  git(repo, "rm", "-q", "src/old.js");
  git(repo, "commit", "-q", "-am", "later");
  const HEAD = git(repo, "rev-parse", "HEAD");
  const tracker = path.join(outside, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({ kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: C }));
  const log = path.join(outside, "calls.log");
  const wrapper = path.join(outside, "checker.sh");
  fs.writeFileSync(wrapper, WRAPPER(log), { mode: 0o755 });
  // the fake checker's Normal.cfg output: the captured violated run, or the test's own longer trace
  let fixture = "broken-violated";
  if (normalOut !== null) {
    fixture = path.join(outside, "long-trace");
    fs.writeFileSync(`${fixture}.out`, normalOut);
    fs.writeFileSync(`${fixture}.rc`, "12\n");
  }
  const map = path.join(outside, "replay.map");
  fs.writeFileSync(map, `Normal.cfg ${fixture}\n`);
  const replayOut = path.join(outside, "replay.out");

  const coverageDoc = (replay) => ({
    schema_version: 1,
    repos: { repo: { synced: C } },
    items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [3, 5] }],
    ...(replay ? { replay } : {}),
  });
  const modelDir = (id) => path.join(specs, "demo.guards", id);
  const model = (id, { replay = null, reviewText = null } = {}) => {
    const dir = modelDir(id);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, "Coverage.json"), `${JSON.stringify(coverageDoc(replay), null, 2)}\n`);
    if (reviewText !== null) fs.writeFileSync(path.join(dir, "Review.md"), reviewText);
    return dir;
  };
  const baseEnv = () => {
    const e = { ...process.env, TMPDIR: tmp, TLC_CMD: wrapper, FAKE_FIXTURES: CAPTURED, REPLAY_MAP: map, REPLAY_OUT: replayOut };
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "NODE_OPTIONS"]) delete e[k];
    return e;
  };
  // after every recording no replay temp dir is left under TMPDIR and the repo has its own worktree only
  const leftovers = () => fs.readdirSync(tmp).filter((n) => n.startsWith("guard-"));
  const worktrees = () => git(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree "));
  const record = (id, { args = [], env = {} } = {}) => {
    const r = spawnSync(process.execPath, [RECORD, specs, "demo", id, modelDir(id), tracker, ...args], { encoding: "utf8", env: { ...baseEnv(), ...env } });
    assert.deepEqual(leftovers(), [], `a guard-* directory is left under TMPDIR after ${id}`);
    assert.equal(worktrees().length, 1, `a worktree is still registered after ${id}: ${worktrees()}`);
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const evidenceRoot = (id) => path.join(specs, "demo.guards.evidence", id);
  const result = (id) => {
    const a = fs.readdirSync(evidenceRoot(id)).sort().at(-1);
    return JSON.parse(fs.readFileSync(path.join(evidenceRoot(id), a, "result.json"), "utf8"));
  };
  const attemptFile = (id, name) => path.join(evidenceRoot(id), fs.readdirSync(evidenceRoot(id)).sort().at(-1), name);
  const section = () => fs.readFileSync(path.join(specs, "demo.guards.md"), "utf8");
  const writeScript = (name, text) => {
    const f = path.join(outside, name);
    fs.writeFileSync(f, text, { mode: 0o755 });
    return f;
  };
  return { root, repo, specs, outside, tmp, tracker, C, HEAD, model, modelDir, baseEnv, record, result, attemptFile, section, worktrees, replayOut, writeScript, log, map };
}

const SH_REPLAY = ["sh", "-c", "git rev-parse HEAD > \"$REPLAY_OUT\"; pwd >> \"$REPLAY_OUT\"; echo OUT-SENTINEL; echo ERR-SENTINEL >&2; echo 'replay: reproduced'; exit 1"];
const replayShell = (body, extra = {}) => ({ argv: ["sh", "-c", body], ...extra });
const REPLAY_FLAG = ["--run-replay"];

test("P-6.1 --run-replay runs the replay in a throwaway worktree at the bound head and records it without changing the attempt's outcome", (t) => {
  const s = sandbox(t);
  s.model("KI-1", { replay: { argv: SH_REPLAY } });
  const plain = s.record("KI-1");
  const base = s.result("KI-1");
  assert.equal(fs.existsSync(s.replayOut), false, "no replay without --run-replay");
  assert.equal(base.outcome, "blocked");
  assert.equal(base.reason, "unpinned checker");
  assert.ok(!("replay" in base));
  assert.match(plain.out, /blocked/);

  s.model("KI-1", { replay: { argv: SH_REPLAY } });
  const r = s.record("KI-1", { args: REPLAY_FLAG });
  assert.equal(r.rc, 2, r.err);
  const res = s.result("KI-1");
  assert.equal(res.replay.exit, 1);
  assert.equal(res.replay.verdict, "reproduced");
  assert.equal(res.replay.commit, s.C);
  assert.equal(res.replay.repo, "repo");
  assert.match(res.replay.stdout_tail, /OUT-SENTINEL/);
  assert.match(res.replay.stderr_tail, /ERR-SENTINEL/);
  const [head, cwd] = fs.readFileSync(s.replayOut, "utf8").trim().split("\n");
  assert.equal(head, s.C, "the replay saw the bound head, not the checkout's later HEAD");
  assert.notEqual(head, s.HEAD);
  assert.notEqual(cwd, s.repo, "the replay never ran in the operator's checkout");
  assert.equal(fs.existsSync(cwd), false, "the worktree directory is gone");
  assert.equal(s.worktrees().length, 1);
  assert.equal(res.outcome, base.outcome);
  assert.equal(res.reason, base.reason);
  assert.match(s.section(), /counterexample replay: violated \(reproduced at /);
});

test("P-6.2 no replay without --run-replay, on a holds run, or without a declared replay", (t) => {
  const s = sandbox(t);
  s.model("KI-1", { replay: { argv: SH_REPLAY } });
  s.record("KI-1");
  assert.equal(fs.existsSync(s.replayOut), false);
  assert.ok(!("replay" in s.result("KI-1")));

  // a runner that printed holds: the replay never starts
  fs.writeFileSync(s.map, "Normal.cfg pass-normal\nWitness.cfg witness-reached\nBroken.cfg broken-violated\n");
  s.model("KI-2", { replay: { argv: SH_REPLAY } });
  const before = s.worktrees();
  const pre = git(s.repo, "worktree", "list", "--porcelain");
  s.record("KI-2", { args: REPLAY_FLAG });
  assert.equal(fs.existsSync(s.replayOut), false);
  assert.ok(!("replay" in s.result("KI-2")));
  assert.ok(!("review" in s.result("KI-2")), "no review on a run that did not print VIOLATED");
  assert.deepEqual(s.worktrees(), before);
  assert.equal(git(s.repo, "worktree", "list", "--porcelain"), pre);

  // a violated run whose Coverage.json declares no replay
  fs.writeFileSync(s.map, "Normal.cfg broken-violated\n");
  s.model("KI-3");
  s.record("KI-3", { args: REPLAY_FLAG });
  assert.ok(!("replay" in s.result("KI-3")));
});

// P-6.3: each case injects its failure; outcome and reason equal the no-replay recording and nothing is left behind
const SWEEP = [
  ["exit 0 and `replay: not reproduced`", () => ({ argv: ["sh", "-c", "echo 'replay: not reproduced'; exit 0"] }), "not reproduced", null],
  ["exit 0 without the line", () => ({ argv: ["sh", "-c", "echo fine; exit 0"] }), "inconclusive", /exit 0/],
  ["exit 1 without the reproduced line", () => ({ argv: ["sh", "-c", "echo nothing; exit 1"] }), "inconclusive", /exit 1/],
  ["exit 0 with the reproduced line", () => ({ argv: ["sh", "-c", "echo 'replay: reproduced'; exit 0"] }), "inconclusive", /exit 0/],
  ["a command that does not exist", () => ({ argv: ["no-such-command-xyz"] }), "inconclusive", /spawn|127/],
  ["a replay that outlives timeout_sec", () => ({ argv: ["sleep", "5"], timeout_sec: 1 }), "inconclusive", /^timeout$/],
  ["a bound head the replay repo does not have", null, "inconclusive", /worktree add/],
  ["an injected worktree remove refusal", null, "inconclusive", /worktree remove/],
];
for (const [name, mk, verdict, why] of SWEEP) {
  test(`P-6.3 sweep:${name} is ${verdict} and changes nothing else`, (t) => {
    const s = sandbox(t);
    let replay;
    if (mk === null && name === "an injected worktree remove refusal") {
      // a PATH git wrapper that refuses `worktree remove`: the checkout stays at the temporary path with its `.git`
      // backlink, so cleanup still deletes it, and the recorded refusal makes the replay inconclusive
      replay = { argv: ["sh", "-c", "echo 'replay: reproduced'; exit 1"] };
      s.model("KI-1", { replay });
      const base = (() => { s.record("KI-1"); return s.result("KI-1"); })();
      s.model("KI-1", { replay });
      const bin = path.join(s.outside, "bin");
      fs.mkdirSync(bin);
      const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
      fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh
case "$*" in *"worktree remove"*) echo "injected worktree remove refusal" >> ${JSON.stringify(path.join(s.outside, "injected.log"))}; exit 128 ;; esac
exec ${JSON.stringify(realGit)} "$@"
`, { mode: 0o755 });
      s.record("KI-1", { args: REPLAY_FLAG, env: { PATH: `${bin}:${process.env.PATH}` } });
      assert.ok(fs.existsSync(path.join(s.outside, "injected.log")), "the injected worktree remove refusal ran");
      const res = s.result("KI-1");
      assert.equal(res.replay.verdict, verdict);
      assert.match(res.replay.why, why);
      assert.equal(res.outcome, base.outcome);
      assert.equal(res.reason, base.reason);
      assert.equal(res.outcome, "blocked");
      return;
    }
    if (mk === null) {
      // the bound head is a commit of the checkout but of no replay repo: a second repo of a workspace that lacks it
      replay = { argv: ["sh", "-c", "echo ran >> \"$REPLAY_OUT\"; echo 'replay: reproduced'; exit 1"] };
      const other = path.join(s.outside, "other");
      fs.mkdirSync(other);
      git(other, "init", "-q", "-b", "main");
      fs.writeFileSync(path.join(other, "x.txt"), "x\n");
      git(other, "add", "-A");
      git(other, "commit", "-q", "-m", "x");
      // bind the replay to a repo whose objects lack the commit: use a workspace of {repo, other} with other bound at its own head
      // is not possible without a second binding, so remove the commit from reach by pointing the worktree add at a missing object
      fs.writeFileSync(path.join(s.outside, "tracker.json"), JSON.stringify({ kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo: s.repo, final_head: s.C }));
      // delete the bound commit's objects is not allowed (history), so shadow git with a wrapper that fails worktree add
      const bin = path.join(s.outside, "bin");
      fs.mkdirSync(bin);
      const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
      fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase "$*" in *"worktree add"*) echo "fatal: invalid reference: bound head" >&2; echo injected >> ${JSON.stringify(path.join(s.outside, "injected.log"))}; exit 128 ;; esac\nexec ${JSON.stringify(realGit)} "$@"\n`, { mode: 0o755 });
      s.model("KI-1", { replay });
      const base = (() => { s.record("KI-1"); return s.result("KI-1"); })();
      s.model("KI-1", { replay });
      s.record("KI-1", { args: REPLAY_FLAG, env: { PATH: `${bin}:${process.env.PATH}` } });
      assert.ok(fs.existsSync(path.join(s.outside, "injected.log")), "the injected worktree add failure ran");
      const res = s.result("KI-1");
      assert.equal(res.replay.verdict, verdict);
      assert.match(res.replay.why, why);
      assert.equal(fs.existsSync(s.replayOut), false, "the replay never ran");
      assert.equal(res.outcome, base.outcome);
      assert.equal(res.reason, base.reason);
      return;
    }
    replay = mk();
    s.model("KI-1", { replay });
    s.record("KI-1");
    const base = s.result("KI-1");
    s.model("KI-1", { replay });
    const r = s.record("KI-1", { args: REPLAY_FLAG });
    const res = s.result("KI-1");
    assert.ok(res.replay, `the replay ran: ${r.err}`);
    assert.equal(res.replay.verdict, verdict, JSON.stringify(res.replay));
    if (why) assert.match(res.replay.why, why);
    assert.equal(res.outcome, base.outcome);
    assert.equal(res.reason, base.reason);
    assert.equal(res.outcome, "blocked");
  });
}

test("P-6.3 a replay that deletes its worktree's .git leaves nothing registered without the test pruning", (t) => {
  const s = sandbox(t);
  s.model("KI-1", { replay: { argv: ["sh", "-c", "pwd > \"$REPLAY_OUT\"; rm -f .git; echo 'replay: reproduced'; exit 1"] } });
  // raw spawn, not record(): with the checkout's .git file gone, nothing proves the directory at the registered path is the
  // replay's, so cleanup removes only the admin entry and deliberately leaves that directory — this test pins that
  const r = spawnSync(process.execPath, [RECORD, s.specs, "demo", "KI-1", s.modelDir("KI-1"), s.tracker, "--run-replay"], { encoding: "utf8", env: s.baseEnv() });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  const res = s.result("KI-1");
  const checkout = fs.readFileSync(s.replayOut, "utf8").trim();
  assert.equal(res.replay.verdict, "inconclusive");
  assert.match(res.replay.why, /worktree remove/);
  assert.equal(s.worktrees().length, 1);
  assert.match(s.section(), /counterexample replay: inconclusive \(worktree remove/);
  assert.deepEqual(fs.readdirSync(s.tmp).filter((n) => n.startsWith("guard-")), [path.basename(checkout)], "exactly the unprovable checkout is left");
  assert.equal(fs.existsSync(path.join(checkout, "src/a.js")), true, "the unprovable checkout's files are untouched");
});

const long = (n) => {
  // a TLC output with an initial state and n steps (the runner's stdout summary keeps 20 states)
  const names = ["Send", "Handle", "Timeout"];
  const states = [`State 1: <Initial predicate>\n/\\ charges = 0\n`];
  for (let i = 2; i <= n + 1; i++) states.push(`State ${i}: <${names[i % 3]} line 1, col 1 to line 2, col 2 of module Checkout>\n/\\ charges = ${i}\n`);
  return `Error: Invariant AtMostOneCharge is violated.\nError: The behavior up to this point is:\n${states.join("\n")}\n${n + 1} states generated, ${n + 1} distinct states found, 0 states left on queue.\nFinished in 00s at (2026-11-25 04:44:12)\n`;
};

const SECTION_REVIEW = (text) => text.split("\n").filter((l) => l.startsWith("- Review:"));

test("P-6.4 review validation against the raw trace, each invalid case with its own reason", (t) => {
  const s = sandbox(t);
  const run = (reviewText, id = "KI-1") => {
    s.model(id, { reviewText });
    s.record(id);
    return s.result(id).review;
  };
  s.model("KI-1");
  s.record("KI-1");
  assert.deepEqual(s.result("KI-1").review, { status: "missing" });
  assert.deepEqual(SECTION_REVIEW(s.section()), ["- Review: missing"]);

  const n = ACTIONS.length;
  const cases = [
    [review({ actions: ACTIONS.slice(0, -1) }), `Review.md has ${n - 1} rows; the trace has ${n} steps`],
    [review({ actions: ["Wrong", ...ACTIONS.slice(1)] }), `row 1 action Wrong is not the trace's ${ACTIONS[0]}`],
    [review({ verdicts: { 2: "Maybe" } }), "row 2 verdict Maybe is not Real bug, Unverified or Model artifact"],
    [review({ verdicts: { 3: "Unverified" } }), "row 3 Unverified names nothing that would settle it"],
    [review({ codes: { 2: "src/a.js:999" } }), `row 2 src/a.js:999 is past the end of src/a.js at ${s.C.slice(0, 8)}`],
    [review({ notModeled: null }), "Not modeled: missing"],
    [review({ bounds: null }), "Bounds: missing"],
  ];
  for (const [text, reason] of cases) {
    const got = run(text);
    assert.deepEqual(got, { status: "invalid", reason });
    assert.deepEqual(SECTION_REVIEW(s.section()), [`- Review: missing (Review.md invalid: ${reason})`]);
  }

  // the bound commit C has src/a.js with 5 lines and src/old.js with 3; the checkout has 8 and no old.js
  assert.deepEqual(run(review({ codes: { 1: "src/a.js:7" } })), { status: "invalid", reason: `row 1 src/a.js:7 is past the end of src/a.js at ${s.C.slice(0, 8)}` });
  const ok = run(review({ codes: { 1: "src/old.js:2" } }));
  assert.equal(ok.status, "valid", JSON.stringify(ok));
  assert.equal(ok.steps, n);
});

test("P-6.5 a valid review is rendered with its basis and one line per row", (t) => {
  const attempt = (replay, outcome = "failed") => ({
    entry: "KI-1", slug: "demo", attempt: "20261101T000000Z-001", date: "2026-11-20", outcome, reason: "", rule_text: ["R"], bounds: ["B"], trace: "State 1",
    ...(replay === undefined ? {} : { replay }),
    review: {
      status: "valid", steps: 4,
      rows: [
        { step: 1, action: "Send", path: "src/a.js", line: 3, verdict: "Real bug", note: "sends twice" },
        { step: 2, action: "Handle", path: "src/b.js", line: 10, verdict: "Unverified", note: "needs a log" },
        { step: 3, action: "Timeout", path: "src/a.js", line: 1, verdict: "Model artifact", note: "" },
        { step: 4, action: "Send", path: "src/a.js", line: 2, verdict: "Model artifact", note: "" },
      ],
      real_bug: 1, unverified: 1, model_artifact: 2, not_modeled: "the provider's clock", bounds: "two attempts",
    },
  });
  const lines = (replay) => {
    const text = renderSection("KI-1", [attempt(replay)], "demo-ki-1").split("\n");
    const at = text.findIndex((l) => l.startsWith("- Review:"));
    return text.slice(at, at + 7);
  };
  const rows = [
    "  - 1 Send src/a.js:3 Real bug: sends twice",
    "  - 2 Handle src/b.js:10 Unverified: needs a log",
    "  - 3 Timeout src/a.js:1 Model artifact",
    "  - 4 Send src/a.js:2 Model artifact",
    "  - Not modeled: the provider's clock",
    "  - Bounds: two attempts",
  ];
  const head = (basis) => `- Review: 4 steps: 1 Real bug (basis ${basis}), 1 Unverified, 2 Model artifact`;
  assert.deepEqual(lines({ verdict: "reproduced", commit: "c".repeat(40) }), [head("observed"), ...rows]);
  for (const replay of [undefined, { verdict: "inconclusive", why: "timeout" }, { verdict: "not reproduced", commit: "c".repeat(40) }]) {
    assert.deepEqual(lines(replay), [head("judgment"), ...rows], JSON.stringify(replay));
  }
});

test("P-6.6 a trace longer than the runner's 20-state summary is validated whole", (t) => {
  const steps = 25;
  const names = ["Send", "Handle", "Timeout"];
  const actions = Array.from({ length: steps }, (_, k) => names[(k + 2) % 3]);
  const s = sandbox(t, { normalOut: long(steps) });
  s.model("KI-1", { reviewText: review({ actions }) });
  const r = s.record("KI-1");
  const res = s.result("KI-1");
  assert.equal(res.review.status, "valid", JSON.stringify(res.review));
  assert.equal(res.review.steps, steps);
  assert.equal(res.review.rows.length, steps);
  assert.equal((fs.readFileSync(s.attemptFile("KI-1", "runner.stdout"), "utf8").match(/^State \d+:/gm) ?? []).length, 20, "the runner's summary shows 20 states");
  assert.match(r.err + r.out, /blocked|KI-1/);

  s.model("KI-1", { reviewText: review({ actions: actions.slice(0, 20) }) });
  s.record("KI-1");
  assert.deepEqual(s.result("KI-1").review, { status: "invalid", reason: `Review.md has 20 rows; the trace has ${steps} steps` });
});

test("P-6.7 a failed attempt with no review object prints `- Review: missing`", () => {
  const text = renderSection("KI-1", [{ entry: "KI-1", slug: "demo", attempt: "20261101T000000Z-001", date: "2026-11-20", outcome: "failed", reason: "", rule_text: [], bounds: [], trace: "State 1" }], "demo-ki-1");
  assert.equal(text.split("\n").filter((l) => l.startsWith("- Review:")).join("|"), "- Review: missing");
  const pass = renderSection("KI-1", [{ entry: "KI-1", slug: "demo", attempt: "20261101T000000Z-001", date: "2026-11-20", outcome: "pass", reason: "", rule_text: [], bounds: [] }], "demo-ki-1");
  assert.doesNotMatch(pass, /- Review:/);
});

test("P-6.8 the replay argv is spawned directly, with no shell", (t) => {
  const s = sandbox(t);
  const script = s.writeScript("replay.mjs", "import fs from 'node:fs';\nfs.writeFileSync(process.env.REPLAY_OUT, JSON.stringify(process.argv.slice(2)));\nconsole.log('replay: reproduced');\nprocess.exit(1);\n");
  const argv = [process.execPath, script, "a b", "$HOME", "*"];
  const spawnLog = path.join(s.outside, "spawn.log");
  const preload = path.join(s.outside, "preload.mjs");
  fs.writeFileSync(preload, `import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const E = process.env;
for (const name of ["spawn", "spawnSync", "execFile", "execFileSync"]) {
  const orig = cp[name];
  cp[name] = function (file, args, opts, ...rest) {
    if (file === E.WATCH_NODE) fs.appendFileSync(E.SPAWN_LOG, JSON.stringify({ name, file, args: Array.isArray(args) ? args : null, shell: (Array.isArray(args) ? opts : args)?.shell ?? null }) + "\\n");
    return orig.call(this, file, args, opts, ...rest);
  };
}
syncBuiltinESMExports();
`);
  s.model("KI-1", { replay: { argv } });
  const r = s.record("KI-1", { args: REPLAY_FLAG, env: { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`, WATCH_NODE: process.execPath, SPAWN_LOG: spawnLog } });
  assert.equal(r.rc, 2, r.err);
  assert.equal(fs.readFileSync(s.replayOut, "utf8"), JSON.stringify(["a b", "$HOME", "*"]));
  const res = s.result("KI-1");
  assert.deepEqual(res.replay.argv, argv);
  assert.equal(res.replay.repo, "repo");
  assert.equal(res.replay.signal, null);
  assert.equal(res.replay.verdict, "reproduced");
  const calls = fs.readFileSync(spawnLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.args?.[0] === script || c.file === process.execPath);
  const replays = calls.filter((c) => JSON.stringify(c.args) === JSON.stringify(argv.slice(1)));
  assert.equal(replays.length, 1, JSON.stringify(calls));
  assert.equal(replays[0].file, argv[0]);
  assert.ok(replays[0].shell === null || replays[0].shell === false);
});

test("P-6.9 the CLI stores a valid review and writes it into the guards section; a Bounds-less review is invalid", (t) => {
  const s = sandbox(t);
  s.model("KI-1", { reviewText: VALID() });
  s.record("KI-1");
  const res = s.result("KI-1");
  assert.equal(res.review.status, "valid");
  const text = s.section();
  const at = text.split("\n").findIndex((l) => l.startsWith("- Review:"));
  const ls = text.split("\n").slice(at, at + 1 + ACTIONS.length);
  assert.equal(ls[0], `- Review: ${ACTIONS.length} steps: 1 Real bug (basis judgment), 1 Unverified, ${ACTIONS.length - 2} Model artifact`);
  ACTIONS.forEach((a, k) => {
    const verdict = k === 1 ? "Real bug: the handler charges twice" : k === 2 ? "Unverified: needs a provider log" : "Model artifact";
    assert.equal(ls[k + 1], `  - ${k + 1} ${a} src/a.js:${(k % 5) + 1} ${verdict}`);
  });

  s.model("KI-1", { reviewText: review({ bounds: null }) });
  s.record("KI-1");
  assert.deepEqual(s.result("KI-1").review, { status: "invalid", reason: "Bounds: missing" });
  assert.deepEqual(SECTION_REVIEW(s.section()), ["- Review: missing (Review.md invalid: Bounds: missing)"]);
});

test("P-6.10 the review is the snapshot's, not the live Review.md's", (t) => {
  const s = sandbox(t);
  const dir = s.model("KI-1", { reviewText: VALID() });
  const hook = path.join(s.outside, "hook.mjs");
  fs.writeFileSync(hook, `import fs from "node:fs";
globalThis[Symbol.for("spec-guard.record.step")] = (name) => {
  if (name === "after-model-snapshot") fs.writeFileSync(process.env.LIVE_REVIEW, process.env.EDITED_REVIEW);
};
`);
  const edited = review({ actions: ACTIONS.slice(0, -1) });
  const r = s.record("KI-1", { env: { NODE_OPTIONS: `--import ${pathToFileURL(hook).href}`, LIVE_REVIEW: path.join(dir, "Review.md"), EDITED_REVIEW: edited } });
  const res = s.result("KI-1");
  assert.equal(fs.readFileSync(path.join(dir, "Review.md"), "utf8"), edited, `the hook ran: ${r.err}`);
  assert.equal(res.review.status, "valid", JSON.stringify(res.review));
  assert.equal(res.review.steps, ACTIONS.length);
  assert.equal(res.reason, "the model changed during the check");
});

test("P-6.11 a configured reproduces_exit, and a replay in the repo named by replay.repo at that repo's bound commit", (t) => {
  const s = sandbox(t);
  const body = (code) => `echo 'replay: reproduced'; exit ${code}`;
  s.model("KI-1", { replay: replayShell(body(3), { reproduces_exit: 3 }) });
  s.record("KI-1", { args: REPLAY_FLAG });
  assert.equal(s.result("KI-1").replay.verdict, "reproduced");
  s.model("KI-1", { replay: replayShell(body(1), { reproduces_exit: 3 }) });
  s.record("KI-1", { args: REPLAY_FLAG });
  assert.equal(s.result("KI-1").replay.verdict, "inconclusive");

  // a two-repo workspace: api and web; web has W and a later W2 and its checkout is at W2
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-record-replay-ws-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const api = path.join(root, "api");
  const web = path.join(root, "web");
  const specs = path.join(api, ".claude/specs");
  const outside = path.join(root, "outside");
  const tmp = path.join(outside, "tmp");
  for (const d of [specs, path.join(web, "src"), path.join(api, "src"), tmp]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(root, ".spec-workspace.json"), '{"repos":{"api":"api","web":"web"}}\n');
  fs.writeFileSync(path.join(specs, "demo.md"), "# Spec: demo\n> Status: APPROVED by user on 2026-12-01\n\nBody.\n");
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), KI_FILE);
  fs.writeFileSync(path.join(api, "src/x.txt"), "x\n");
  fs.writeFileSync(path.join(web, "src/a.js"), A_JS);
  for (const d of [api, web]) { git(d, "init", "-q", "-b", "main"); git(d, "add", "-A"); git(d, "commit", "-q", "-m", "first"); }
  const A = git(api, "rev-parse", "HEAD");
  const W = git(web, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(web, "src/other.txt"), "later\n");
  git(web, "add", "-A");
  git(web, "commit", "-q", "-m", "second");
  const W2 = git(web, "rev-parse", "HEAD");
  assert.notEqual(W, W2);
  const dir = path.join(specs, "demo.guards/KI-1");
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, "Coverage.json"), JSON.stringify({
    schema_version: 1,
    repos: { api: { synced: A }, web: { synced: W } },
    items: [{ repo: "web", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [3, 5] }],
    replay: { repo: "web", argv: ["sh", "-c", "git rev-parse HEAD > \"$REPLAY_OUT\"; echo 'replay: reproduced'; exit 3"], reproduces_exit: 3 },
  }));
  const wrapper = path.join(outside, "checker.sh");
  fs.writeFileSync(wrapper, WRAPPER(path.join(outside, "calls.log")), { mode: 0o755 });
  const map = path.join(outside, "replay.map");
  fs.writeFileSync(map, "Normal.cfg broken-violated\n");
  const replayOut = path.join(outside, "replay.out");
  const env = { ...process.env, TMPDIR: tmp, TLC_CMD: wrapper, FAKE_FIXTURES: CAPTURED, REPLAY_MAP: map, REPLAY_OUT: replayOut };
  for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "NODE_OPTIONS"]) delete env[k];
  const r = spawnSync(process.execPath, [RECORD, specs, "demo", "KI-1", dir, "--commit", `api=${A}`, "--commit", `web=${W}`, "--run-replay"], { encoding: "utf8", env });
  const evidence = path.join(specs, "demo.guards.evidence/KI-1");
  const res = JSON.parse(fs.readFileSync(path.join(evidence, fs.readdirSync(evidence).sort().at(-1), "result.json"), "utf8"));
  assert.ok(res.replay, `${r.stdout}${r.stderr}`);
  assert.equal(res.replay.repo, "web");
  assert.equal(res.replay.commit, W);
  assert.equal(res.replay.verdict, "reproduced", JSON.stringify(res.replay));
  assert.equal(fs.readFileSync(replayOut, "utf8").trim(), W, "the replay ran at W, not W2");
  assert.equal(git(web, "rev-parse", "HEAD"), W2, "web's checkout is untouched");
  assert.equal(git(web, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length, 1);
  assert.equal(git(api, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length, 1);
  assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.startsWith("guard-")), []);
});
