// Sprint 3B perf pins: the Rex lane poll loop, companion wrappers, rollout/transcript scanning and guard-maintain RAM.
// Each test pins behavior that must stay identical while the work around it got cheaper.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createEventReader } from "../companions/_shared/rex-lane.mjs";
import { ensureGrokLaneServer, ensureMuseLaneServer } from "../companions/_shared/lane-mcp.mjs";
import { readOnlySandbox } from "../companions/_shared/read-only-sandbox.mjs";
import { claudeLauncher, transcriptUsage } from "../companions/claude/2.1.0/scripts/claude-companion.mjs";
import { consumeCodexEvent, findRollout, readRollout } from "../companions/codex/2.1.0/scripts/codex-companion.mjs";
import { closeRunTabs } from "../server/rex.mjs";
import { driftReport, readCoverage } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const tmp = (t, prefix) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- rex-lane: incremental turn-end reader
test("createEventReader reads turn-end.ndjson by byte offset, keeps partial lines for the next poll, and restarts on truncation", (t) => {
  const file = path.join(tmp(t, "perf-events-"), "turn-end.ndjson");
  fs.writeFileSync(file, "");
  const read = createEventReader(file);
  assert.deepEqual(read(), []);
  const line = (p) => JSON.stringify({ at: "x", payload: p }) + "\n";
  fs.appendFileSync(file, line({ n: 1 }));
  assert.deepEqual(read(), [{ n: 1 }]);
  // a half-written line is not consumed, and is not lost
  const second = line({ n: 2 });
  fs.appendFileSync(file, second.slice(0, 10));
  assert.deepEqual(read(), [{ n: 1 }]);
  fs.appendFileSync(file, second.slice(10) + "not json\n" + line({ n: 3 }));
  assert.deepEqual(read(), [{ n: 1 }, { n: 2 }, { n: 3 }]);
  // unchanged file: the same events, no growth
  assert.deepEqual(read(), [{ n: 1 }, { n: 2 }, { n: 3 }]);
  // truncated and rewritten (a new attempt): starts over
  fs.writeFileSync(file, line({ n: 9 }));
  assert.deepEqual(read(), [{ n: 9 }]);
  // a missing file reads as the events so far
  fs.rmSync(file);
  assert.deepEqual(read(), [{ n: 9 }]);
});

// ---- claude: transcript usage and clauth lookup
test("transcriptUsage pre-filters lines but sums exactly the assistant usages, once per message id", (t) => {
  const file = path.join(tmp(t, "perf-transcript-"), "t.jsonl");
  const a = (id, u) => JSON.stringify({ type: "assistant", message: { id, usage: u } });
  fs.writeFileSync(file, [
    JSON.stringify({ type: "user", message: { content: "assistant usage mentioned in a user line" } }),
    a("m1", { input_tokens: 3, output_tokens: 4, service_tier: "x" }),
    a("m1", { input_tokens: 3, output_tokens: 4 }),
    "not json but has assistant and usage",
    a("m2", { input_tokens: 10, output_tokens: 1 }),
    JSON.stringify({ type: "assistant", message: { id: "m3" } }),
    "",
  ].join("\n"));
  assert.deepEqual(transcriptUsage(file), { input_tokens: 13, output_tokens: 5 });
  assert.equal(transcriptUsage(path.join(path.dirname(file), "missing.jsonl")), null);
});

test("claudeLauncher finds clauth by walking PATH (no shell), honours CLAUTH_BIN and the other switches", (t) => {
  const bin = tmp(t, "perf-clauth-");
  const exe = path.join(bin, "clauth");
  fs.writeFileSync(exe, "#!/bin/sh\n");
  fs.chmodSync(exe, 0o755);
  const plain = path.join(bin, "not-exec");
  fs.mkdirSync(path.join(bin, "sub"));
  const env = { PATH: `/nonexistent${path.delimiter}${bin}`, CLAUDE_CONFIG_DIR: "/h/.clauth/profiles/iwc/runtime-1" };
  assert.deepEqual(claudeLauncher(env), { cmd: exe, pre: ["start", "iwc"], resume: "clauth start iwc", profile: "iwc" });
  assert.equal(claudeLauncher({ ...env, SPEC_LANE_CLAUTH_PROFILE: "0" }).profile, null);
  assert.equal(claudeLauncher({ ...env, PATH: "/nonexistent" }).profile, null);
  fs.writeFileSync(plain, "x");
  assert.equal(claudeLauncher({ ...env, PATH: bin.replace(/$/, "") + path.delimiter + path.join(bin, "sub") }).cmd, exe);
  assert.equal(claudeLauncher({ ...env, CLAUTH_BIN: "/opt/clauth" }).cmd, "/opt/clauth");
  assert.equal(claudeLauncher({ ...env, CLAUDE_BIN: "/opt/claude" }).profile, null);
});

// ---- codex: headless usage, rollout lookup and tail reads
test("consumeCodexEvent collects turn.completed usage while it streams, and still reads thread, answer and failure", () => {
  const cap = { threadId: null, finalMessage: "", failure: null, sawAgentMessage: false, usage: [] };
  for (const e of [
    { type: "thread.started", thread_id: "t-1" },
    { type: "item.completed", item: { type: "agent_message", text: "answer" } },
    { type: "item.completed", item: { type: "agent_message", text: "" } },
    { type: "turn.completed", usage: { input_tokens: 2 } },
    { type: "turn.completed", usage: { input_tokens: 5 } },
    { type: "turn.failed", error: { message: "boom" } },
  ]) consumeCodexEvent(JSON.stringify(e), cap);
  consumeCodexEvent("not json", cap);
  consumeCodexEvent("", cap);
  assert.deepEqual(cap, { threadId: "t-1", finalMessage: "answer", failure: "boom", sawAgentMessage: true, usage: [{ input_tokens: 2 }, { input_tokens: 5 }] });
});

test("findRollout finds a thread's rollout by id in today's folder and memoizes it; readRollout tail-reads usage", (t) => {
  const home = tmp(t, "perf-codex-");
  const prev = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => { if (prev === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = prev; });
  const d = new Date();
  const dir = path.join(home, "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  fs.mkdirSync(dir, { recursive: true });
  const ev = (ts, payload) => JSON.stringify({ timestamp: ts, type: "event_msg", payload });
  const mine = path.join(dir, "rollout-a-t-mine.jsonl");
  fs.writeFileSync(path.join(dir, "rollout-b-t-other.jsonl"), ev(new Date().toISOString(), { type: "task_complete", last_agent_message: "other lane" }) + "\n");
  const filler = JSON.stringify({ type: "response_item", payload: { text: "x".repeat(1000) } });
  fs.writeFileSync(mine, [
    ev("2020-01-01T00:00:00Z", { type: "task_complete", last_agent_message: "earlier turn" }),
    ...Array(600).fill(filler),
    ev(new Date().toISOString(), { type: "token_count", info: { total_token_usage: { input_tokens: 7 } } }),
    ev(new Date().toISOString(), { type: "task_complete", last_agent_message: "this turn" }),
  ].join("\n") + "\n");
  assert.equal(findRollout("t-mine"), mine);
  assert.equal(findRollout(null), null);
  assert.equal(findRollout("t-none"), null);
  // memoized: the answer survives the directory being unreadable only while the file exists
  assert.equal(findRollout("t-mine"), mine);
  assert.equal(readRollout(mine, Date.now() - 60000).finalMessage, "this turn");
  assert.equal(readRollout(mine).finalMessage, "this turn");
  assert.deepEqual(readRollout(mine, 0, { tailBytes: 256 * 1024 }).usage, { input_tokens: 7 });
  assert.ok(fs.statSync(mine).size > 256 * 1024, "the fixture really is larger than the tail window");
});

// ---- lane-mcp: the verified `mcp list` state is stamped
function fakeMcpCli(dir, { listed }) {
  const bin = path.join(dir, "fake-mcp");
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${dir}/calls.log"\ncase "$1 $2" in\n  "mcp list") printf '%s' '${listed}' ;;\nesac\nexit 0\n`);
  fs.chmodSync(bin, 0o755);
  return bin;
}
function laneEnv(dir, serverPath) {
  const mcp = path.join(dir, "mcp.json");
  fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { "spec-lane": { command: "node", args: [serverPath, "--lane"] } } }));
  const cfg = path.join(dir, "lane.json");
  fs.writeFileSync(cfg, JSON.stringify({ mcp_config: mcp, servers: [{ name: "linear" }] }));
  const home = path.join(dir, "home");
  fs.mkdirSync(home, { recursive: true });
  return { SPEC_LANE_CONFIG: cfg, GROK_HOME: home, GROK_PLUGIN_STATE_DIR: path.join(dir, "gstate"), MUSE_CONFIG_DIR: home, MUSE_PLUGIN_STATE_DIR: path.join(dir, "mstate") };
}
const callCount = (dir) => { try { return fs.readFileSync(path.join(dir, "calls.log"), "utf8").split("\n").filter(Boolean).length; } catch { return 0; } };

for (const [name, ensure] of [["grok", ensureGrokLaneServer], ["muse", ensureMuseLaneServer]]) {
  test(`lane-mcp (${name}): the second lane skips the full CLI while the server path and config are unchanged`, (t) => {
    const dir = tmp(t, `perf-mcp-${name}-`);
    const server = "/srv/review-tracker.mjs";
    const env = laneEnv(dir, server);
    const bin = fakeMcpCli(dir, { listed: `spec-lane ${server} linear` });
    const logs = [];
    ensure(bin, (s) => logs.push(s), env);
    assert.equal(callCount(dir), 1, "the first lane lists once (already registered, nothing to add)");
    ensure(bin, (s) => logs.push(s), env);
    assert.equal(callCount(dir), 1, "the second lane spawns nothing");
    assert.deepEqual(logs, [], "nothing missing, nothing registered");
    // the config changing invalidates the stamp
    fs.writeFileSync(path.join(env.GROK_HOME, "config.json"), "{}");
    ensure(bin, (s) => logs.push(s), env);
    assert.equal(callCount(dir), 2);
    // another server path too
    const env2 = laneEnv(dir, "/srv/other.mjs");
    ensure(bin, (s) => logs.push(s), env2);
    assert.ok(callCount(dir) >= 3, "a different server path lists again (and registers it)");
  });

  test(`lane-mcp (${name}): a cached lane still reports allowlisted integrations that are not configured`, (t) => {
    const dir = tmp(t, `perf-mcp-miss-${name}-`);
    const server = "/srv/review-tracker.mjs";
    const env = laneEnv(dir, server);
    const bin = fakeMcpCli(dir, { listed: `spec-lane ${server}` });
    const logs = [];
    ensure(bin, (s) => logs.push(s), env);
    ensure(bin, (s) => logs.push(s), env);
    assert.equal(callCount(dir), 1);
    assert.equal(logs.length, 2);
    assert.ok(logs.every((l) => /not configured for this CLI.*linear/.test(l)));
  });
}

// ---- read-only sandbox: one git call for toplevel and common dir
test("readOnlySandbox names the work tree and the git common dir of a linked worktree from one git call", { skip: process.platform !== "darwin" || !fs.existsSync("/usr/bin/sandbox-exec") }, (t) => {
  const root = tmp(t, "perf-sandbox-");
  const main = fs.realpathSync(root);
  const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" });
  git(main, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(main, "a"), "a");
  git(main, "add", "a");
  git(main, "commit", "-qm", "a");
  git(main, "worktree", "add", "-q", path.join(main, "wt"), "-b", "side");
  const sb = readOnlySandbox(path.join(main, "wt"), "perf", []);
  assert.deepEqual(sb.paths.sort(), [path.join(main, ".git"), path.join(main, "wt")].sort());
  const plain = tmp(t, "perf-sandbox-plain-");
  assert.deepEqual(readOnlySandbox(plain, "perf", []).paths, [fs.realpathSync(plain)]);
});

// ---- server/rex.mjs: closeRunTabs reaps every block once and closes the windows
test("closeRunTabs stops the process trees of every block of every tab in one batch and closes the windows", async (t) => {
  const dir = tmp(t, "perf-close-");
  const rexBin = path.join(dir, "rex");
  fs.writeFileSync(rexBin, `#!/bin/sh\necho "$@" >> "${dir}/rex.log"\nexit 0\n`);
  fs.chmodSync(rexBin, 0o755);
  const prevBin = process.env.REX_BIN;
  process.env.REX_BIN = rexBin;
  delete process.env.REVIEW_TRACKER_REX_KEEP;
  t.after(() => { if (prevBin === undefined) delete process.env.REX_BIN; else process.env.REX_BIN = prevBin; });
  const children = [];
  t.after(() => { for (const c of children) { try { process.kill(-c.pid, "SIGKILL"); } catch {} } });
  const tabsRoot = path.join(dir, "tabs");
  for (const [tabName, windowId, n] of [["a", "window:1", 2], ["b", "window:2", 1]]) {
    const blocks = [];
    for (let i = 0; i < n; i += 1) {
      const c = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
      c.unref();
      children.push(c);
      const pidfile = path.join(dir, `${tabName}${i}.pid`);
      fs.writeFileSync(pidfile, `${c.pid} ${c.pid} Thu Jan  1 00:00:00 1970\n`);
      blocks.push({ key: `${tabName}${i}`, block_id: `block:${tabName}${i}`, pidfile });
    }
    fs.mkdirSync(path.join(tabsRoot, tabName), { recursive: true });
    fs.writeFileSync(path.join(tabsRoot, tabName, "tab.json"), JSON.stringify({ window_id: windowId, blocks }));
  }
  const ps = spawnSync("ps", ["-o", "pid=", "-p", String(children[0].pid)], { encoding: "utf8" });
  if (ps.status !== 0) { t.skip("ps is not available here"); return; }
  const started = Date.now();
  const closed = closeRunTabs(tabsRoot);
  const took = Date.now() - started;
  assert.deepEqual(closed.sort(), ["window:1", "window:2"]);
  await sleep(200);
  for (const c of children) assert.throws(() => process.kill(c.pid, 0), `block process ${c.pid} is gone`);
  assert.deepEqual(fs.readFileSync(path.join(dir, "rex.log"), "utf8").split("\n").filter(Boolean).sort(), ["window close window:1", "window close window:2"]);
  assert.ok(took < 5000, `closeRunTabs took ${took}ms`);
  assert.deepEqual(closeRunTabs(path.join(dir, "no-such-root")), []);
  process.env.REVIEW_TRACKER_REX_KEEP = "1";
  t.after(() => delete process.env.REVIEW_TRACKER_REX_KEEP);
  assert.deepEqual(closeRunTabs(tabsRoot), []);
});

// ---- guard-maintain
test("readCoverage keeps rejecting inexact integers from the one parse", (t) => {
  const dir = tmp(t, "perf-cov-");
  const write = (text) => fs.writeFileSync(path.join(dir, "Coverage.json"), text);
  const cov = (lines, extra = "") => `{"schema_version":1,"repos":{"repo":{"synced":"${"a".repeat(40)}"}},"items":[{"repo":"repo","path":"a.js","symbol":"f","definition":"^f","lines":${lines}}]${extra}}`;
  assert.ok(readCoverage(dir).absent);
  write(cov("[1, 2]"));
  assert.ok(readCoverage(dir).coverage);
  write(cov("[1.0, 2]"));
  assert.equal(readCoverage(dir).reason, "Coverage.json item 0 is incomplete");
  write(cov("[1, 2e0]"));
  assert.equal(readCoverage(dir).reason, "Coverage.json item 0 is incomplete");
  write(cov("[1, 9007199254740993]"));
  assert.equal(readCoverage(dir).reason, "Coverage.json item 0 is incomplete");
  write(cov("[1, 2]", ',"replay":{"argv":["x"],"reproduces_exit":1.0}'));
  assert.equal(readCoverage(dir).reason, "Coverage.json replay is incomplete");
  write(cov("[1, 2]").replace('"schema_version":1', '"schema_version":1.0'));
  assert.equal(readCoverage(dir).reason, "Coverage.json schema_version must be 1");
  write(cov("[1, 2]", ',"extra":1.5'));
  assert.ok(readCoverage(dir).coverage, "a float outside the integer fields stays as written");
  write("{");
  assert.equal(readCoverage(dir).reason, "Coverage.json is not valid JSON");
});

test("the streaming move and writer scans give the report the whole-file scans gave: CRLF, last-line without newline, several items and writers", (t) => {
  const repo = tmp(t, "perf-guard-");
  const git = (...a) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...a], { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "--object-format=sha1");
  const f = "function f() {\n  return 1;\n}\n";
  const g = "function g() { return 2; }";
  fs.writeFileSync(path.join(repo, "orig-f.js"), f);
  fs.writeFileSync(path.join(repo, "orig-g.js"), g + "\n");
  fs.writeFileSync(path.join(repo, "gone.js"), "function h() { return 3; }\n");
  git("add", "-A");
  git("commit", "-qm", "one");
  const synced = git("rev-parse", "HEAD");
  fs.writeFileSync(path.join(repo, "orig-f.js"), "// moved\n");
  fs.writeFileSync(path.join(repo, "orig-g.js"), "// moved\n");
  fs.writeFileSync(path.join(repo, "gone.js"), "// removed\n");
  fs.writeFileSync(path.join(repo, "new-f.js"), "// top\r\n" + f.replace(/\n/g, "\r\n"));      // CRLF
  fs.writeFileSync(path.join(repo, "new-g.js"), "// top\n" + g);                                // no final newline
  fs.writeFileSync(path.join(repo, "writes.js"), "state.status = 1;\nok();\nstate.status = 2;\n");
  fs.writeFileSync(path.join(repo, "bin.dat"), Buffer.from("state.status = 3;\n\0\n"));
  git("add", "-A");
  git("commit", "-qm", "two");
  const coverage = {
    schema_version: 1,
    repos: { repo: { synced } },
    items: [
      { repo: "repo", path: "orig-f.js", symbol: "f", definition: "^function f\\(", lines: [1, 3] },
      { repo: "repo", path: "orig-g.js", symbol: "g", definition: "^function g\\(", lines: [1, 1] },
      { repo: "repo", path: "gone.js", symbol: "h", definition: "^function h\\(", lines: [1, 1] },
    ],
    writers: [{ repo: "repo", pattern: "state\\.status = " }, { repo: "repo", pattern: "ok\\(" }],
    excluded_writers: [{ repo: "repo", path: "writes.js", text: "  ok();  ", reason: "read-only call" }],
  };
  const r = driftReport(coverage, { repo });
  assert.deepEqual(r.lines, [
    "moved f -> new-f.js:2",
    "moved g -> new-g.js:2",
    "unlocated h",
    "new writer writes.js:1",
    "new writer writes.js:3",
  ]);
  assert.deepEqual(r.writers, [{ repo: "repo", path: "writes.js", line: 1 }, { repo: "repo", path: "writes.js", line: 3 }]);
});
