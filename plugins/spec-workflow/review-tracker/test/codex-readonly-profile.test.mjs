// codex-companion: a read-only lane runs under the read-only-filesystem + network permission profile (never --sandbox),
// executor lanes keep their sandbox argv, and a codex that rejects the profile makes a read-only lane fall back to full
// access once, saying so on stderr. Runs against a fake codex CLI; no model call.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const companion = path.join(here, "../companions/codex/2.1.0/scripts/codex-companion.mjs");
const { READ_ONLY_RULE } = await import("../companions/_shared/read-only-rule.mjs");

// written here, not derived from the companion
const PROFILE = [
  'sandbox_mode="read-only"',
  'permissions.spec-lane-read.filesystem={":root"="read"}',
  "permissions.spec-lane-read.network.enabled=true",
  'default_permissions="spec-lane-read"',
];
const WORKER = 'plugins={"spec-workflow@spec-workflow-local"={enabled=false}}';
const REJECT = "Error: default_permissions requires a [permissions] table";

const FAKE = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
let stdin = "";
if (args[0] === "exec") { try { stdin = fs.readFileSync(0, "utf8"); } catch {} }
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, stdin }) + "\\n");
if (args[0] === "sandbox") {
  if (process.env.FAKE_PROFILE === "reject") { process.stderr.write(${JSON.stringify(REJECT)} + "\\n"); process.exit(1); }
  process.exit(0);
}
const lines = [
  { type: "thread.started", thread_id: "00000000-0000-4000-8000-0000000000aa" },
  { type: "item.completed", item: { type: "agent_message", text: "answer" } },
  { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
];
process.stdout.write(lines.map((l) => JSON.stringify(l)).join("\\n") + "\\n");
`;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-profile-"));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  const git = (...a) => assert.equal(spawnSync("git", a, { cwd: repo }).status, 0);
  git("init", "-q");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  fs.writeFileSync(path.join(repo, "a.txt"), "changed\n");
  const bin = path.join(root, "codex");
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  return { root, repo, bin, log: path.join(root, "calls.jsonl") };
}

function run(ctx, args, profile = "ok") {
  const env = { ...process.env, CODEX_BIN: ctx.bin, FAKE_LOG: ctx.log, FAKE_PROFILE: profile, REVIEW_TRACKER_REX: "0",
    CODEX_PLUGIN_STATE_DIR: path.join(ctx.root, "state") };
  for (const k of ["SPEC_LANE_META", "REX_BLOCK", "REX_SERVER", "SPEC_APPROVED_MODEL", "SPEC_APPROVED_EFFORT", "NODE_TEST_CONTEXT", "CODEX_COMPANION_MODEL"]) delete env[k];
  const r = spawnSync(process.execPath, [companion, ...args], { cwd: ctx.repo, env, encoding: "utf8", timeout: 30000 });
  return r;
}

const calls = (ctx) => fs.readFileSync(ctx.log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const execCalls = (ctx) => calls(ctx).filter((c) => c.args[0] === "exec");
const sandboxCalls = (ctx) => calls(ctx).filter((c) => c.args[0] === "sandbox");
const reset = (ctx) => fs.rmSync(ctx.log, { force: true });
// the value after each --config
const configs = (args) => args.flatMap((a, i) => (a === "--config" ? [args[i + 1]] : []));
const hasProfile = (args) => PROFILE.every((c) => configs(args).includes(c));

test("P-1.1 a fresh read-only task runs under the profile, never --sandbox", () => {
  const ctx = setup();
  const r = run(ctx, ["task", "--read-only", "--fresh", "--model", "gpt-test", "x"]);
  assert.equal(r.status, 0, r.stderr);
  const [call] = execCalls(ctx);
  assert.ok(hasProfile(call.args), JSON.stringify(call.args));
  assert.ok(!call.args.includes("--sandbox"));
  assert.ok(!call.args.some((a) => a.includes("danger-full-access")));
  assert.match(r.stderr, /read-only \(profile: no file writes, network on\)/);
});

test("P-1.2 the review subcommand runs under the profile", () => {
  const ctx = setup();
  const r = run(ctx, ["review", "--model", "gpt-test"]);
  assert.equal(r.status, 0, r.stderr);
  const [call] = execCalls(ctx);
  assert.ok(hasProfile(call.args), JSON.stringify(call.args));
  assert.ok(!call.args.includes("--sandbox"));
});

test("P-1.3 a resumed read-only task carries the profile on exec resume", () => {
  const ctx = setup();
  assert.equal(run(ctx, ["task", "--read-only", "--fresh", "--model", "gpt-test", "x"]).status, 0);
  reset(ctx);
  const r = run(ctx, ["task", "--read-only", "--resume-last", "--model", "gpt-test", "y"]);
  assert.equal(r.status, 0, r.stderr);
  const [call] = execCalls(ctx);
  assert.deepEqual(call.args.slice(0, 3), ["exec", "resume", "00000000-0000-4000-8000-0000000000aa"]);
  assert.ok(hasProfile(call.args), JSON.stringify(call.args));
  assert.ok(!call.args.includes('sandbox_mode="danger-full-access"'));
});

test("P-2.1 executor argv is unchanged on fresh and resume, and runs no preflight", () => {
  const ctx = setup();
  const strip = (args) => args.slice(0, -1); // the trailing "-" (prompt on stdin) is compared too
  let r = run(ctx, ["task", "--fresh", "--model", "gpt-test", "x"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(execCalls(ctx)[0].args, ["exec", "--json", "--skip-git-repo-check", "--sandbox", "workspace-write", "--model", "gpt-test", "--config", WORKER, "-"]);
  reset(ctx);
  r = run(ctx, ["task", "--full-access", "--fresh", "--model", "gpt-test", "x"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(execCalls(ctx)[0].args, ["exec", "--json", "--skip-git-repo-check", "--sandbox", "danger-full-access", "--model", "gpt-test", "--config", WORKER, "-"]);
  reset(ctx);
  r = run(ctx, ["task", "--resume-last", "--model", "gpt-test", "y"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(strip(execCalls(ctx)[0].args), ["exec", "resume", "00000000-0000-4000-8000-0000000000aa", "--json", "--skip-git-repo-check", "--config", 'sandbox_mode="workspace-write"', "--model", "gpt-test", "--config", WORKER]);
  reset(ctx);
  r = run(ctx, ["task", "--full-access", "--resume-last", "--model", "gpt-test", "y"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(strip(execCalls(ctx)[0].args), ["exec", "resume", "00000000-0000-4000-8000-0000000000aa", "--json", "--skip-git-repo-check", "--config", 'sandbox_mode="danger-full-access"', "--model", "gpt-test", "--config", WORKER]);
  assert.equal(sandboxCalls(ctx).length, 0);
  for (const c of execCalls(ctx)) assert.ok(!configs(c.args).some((v) => v.startsWith("permissions.") || v.startsWith("default_permissions")));
});

test("P-3.1 a rejected profile: full access, one fallback line, rule kept", () => {
  const ctx = setup();
  const r = run(ctx, ["task", "--read-only", "--fresh", "--model", "gpt-test", "x"], "reject");
  assert.equal(r.status, 0, r.stderr);
  const [call] = execCalls(ctx);
  assert.ok(call.args.includes("--sandbox") && call.args[call.args.indexOf("--sandbox") + 1] === "danger-full-access", JSON.stringify(call.args));
  assert.ok(!configs(call.args).some((v) => v.startsWith("permissions.") || v.startsWith("default_permissions")));
  const lines = r.stderr.split("\n").filter((l) => /permission profile unavailable \(Error: default_permissions requires a \[permissions\] table\)/.test(l));
  assert.equal(lines.length, 1, r.stderr);
  assert.ok(call.stdin.includes("## Read-only lane rule"));
  assert.ok(call.stdin.includes(READ_ONLY_RULE));
  assert.match(r.stderr, /read-only \(fallback: full access\)/);
});

test("P-3.2 a usable profile: one preflight, no full access", () => {
  const ctx = setup();
  const r = run(ctx, ["task", "--read-only", "--fresh", "--model", "gpt-test", "x"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(sandboxCalls(ctx).length, 1);
  assert.ok(!execCalls(ctx)[0].args.some((a) => a.includes("danger-full-access")));
  assert.doesNotMatch(r.stderr, /permission profile unavailable/);
});

test("P-3.3 the preflight argv is exact", () => {
  const ctx = setup();
  assert.equal(run(ctx, ["task", "--read-only", "--fresh", "--model", "gpt-test", "x"]).status, 0);
  assert.deepEqual(sandboxCalls(ctx)[0].args, [
    "sandbox",
    "-c", 'sandbox_mode="read-only"',
    "-c", 'permissions.spec-lane-read.filesystem={":root"="read"}',
    "-c", "permissions.spec-lane-read.network.enabled=true",
    "-c", 'default_permissions="spec-lane-read"',
    "--", "true",
  ]);
});

test("P-3.4 a rejected profile on resume: full access via sandbox_mode, one fallback line", () => {
  const ctx = setup();
  assert.equal(run(ctx, ["task", "--read-only", "--fresh", "--model", "gpt-test", "x"]).status, 0);
  reset(ctx);
  const r = run(ctx, ["task", "--read-only", "--resume-last", "--model", "gpt-test", "y"], "reject");
  assert.equal(r.status, 0, r.stderr);
  const [call] = execCalls(ctx);
  assert.equal(call.args[1], "resume");
  assert.ok(configs(call.args).includes('sandbox_mode="danger-full-access"'), JSON.stringify(call.args));
  assert.ok(!configs(call.args).some((v) => v.startsWith("permissions.") || v.startsWith("default_permissions")));
  assert.equal(r.stderr.split("\n").filter((l) => l.includes("permission profile unavailable")).length, 1);
});
