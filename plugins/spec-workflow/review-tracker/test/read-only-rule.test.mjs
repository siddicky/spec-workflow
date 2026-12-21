import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { READ_ONLY_RULE } from "../companions/_shared/read-only-rule.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const COMPANIONS_DIR = path.join(here, "../companions");

const VENDORS = [
  {
    name: "codex",
    binEnv: "CODEX_BIN",
    stateEnv: "CODEX_PLUGIN_STATE_DIR",
    script: path.join(COMPANIONS_DIR, "codex/2.1.0/scripts/codex-companion.mjs"),
    output: [
      { type: "thread.started", thread_id: "00000000-0000-4000-8000-000000000001" },
      { type: "item.completed", item: { type: "agent_message", text: "ok" } },
      { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
    ].map((item) => JSON.stringify(item) + "\n").join(""),
    extractPrompt: (captured) => captured.stdin,
  },
  {
    name: "claude",
    binEnv: "CLAUDE_BIN",
    stateEnv: "CLAUDE_PLUGIN_STATE_DIR",
    script: path.join(COMPANIONS_DIR, "claude/2.1.0/scripts/claude-companion.mjs"),
    output: JSON.stringify({ result: "ok", session_id: "00000000-0000-4000-8000-000000000001" }),
    extractPrompt: (captured) => captured.stdin,
  },
  {
    name: "muse",
    binEnv: "MUSE_BIN",
    stateEnv: "MUSE_PLUGIN_STATE_DIR",
    script: path.join(COMPANIONS_DIR, "muse/0.3.0/scripts/muse-companion.mjs"),
    output: "ok\n",
    extractPrompt: (captured) => captured.promptFile,
  },
  {
    name: "grok",
    binEnv: "GROK_BIN",
    stateEnv: "GROK_PLUGIN_STATE_DIR",
    script: path.join(COMPANIONS_DIR, "grok/0.3.0/scripts/grok-companion.mjs"),
    output: JSON.stringify({ text: "ok", stopReason: "end_turn" }) + "\n",
    extractPrompt: (captured) => captured.promptFile,
  },
  {
    name: "agy",
    binEnv: "AGY_BIN",
    stateEnv: "AGY_PLUGIN_STATE_DIR",
    script: path.join(COMPANIONS_DIR, "agy/0.1.0/scripts/agy-companion.mjs"),
    output: JSON.stringify({
      event: "result",
      result: { conversation_id: "11111111-2222-4333-8444-555555555555", status: "SUCCESS", response: "ok" },
    }) + "\n",
    extractPrompt: (captured) => JSON.parse(captured.stdin.trim()).message.content,
  },
];

const STRIP_ENV = [
  "NODE_TEST_CONTEXT",
  "REX_BLOCK",
  "REX_SERVER",
  "REX_SESSION",
  "SPEC_LANE_META",
  "SPEC_LANE_CONFIG",
  "SPEC_RALPH_CHILD_PIDFILE",
  "SPEC_APPROVED_MODEL",
  "SPEC_APPROVED_EFFORT",
  "CLUESTACK_SESSION",
];

function makeTempRepo({ dirty = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "read-only-rule-"));
  const init = spawnSync("git", ["init", "-q", root], { encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  const commit = spawnSync(
    "git",
    ["-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-q", "--allow-empty", "-m", "init"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(commit.status, 0, commit.stderr);
  if (dirty) fs.writeFileSync(path.join(root, "change.txt"), "uncommitted\n");
  return root;
}

function writeFakeCli(root, vendor) {
  const fake = path.join(root, `fake-${vendor.name}`);
  fs.writeFileSync(
    fake,
    `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
const captureFile = process.env.FAKE_CAPTURE_FILE;
const pfIdx = argv.indexOf("--prompt-file");
const finish = (stdin) => {
  const promptFile = pfIdx !== -1 && argv[pfIdx + 1] ? fs.readFileSync(argv[pfIdx + 1], "utf8") : null;
  fs.writeFileSync(captureFile, JSON.stringify({ argv, stdin, promptFile }));
  process.stdout.write(${JSON.stringify(vendor.output)});
};
if (pfIdx !== -1) {
  finish("");
} else {
  let stdin = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { stdin += chunk; });
  process.stdin.on("end", () => finish(stdin));
}
`,
    { mode: 0o700 },
  );
  return fake;
}

function runVendor(vendor, args, { root, fakeCli }) {
  const captureFile = path.join(root, `capture-${vendor.name}.json`);
  try { fs.rmSync(captureFile, { force: true }); } catch {}
  const env = {
    ...process.env,
    PATH: "/usr/bin:/bin",
    REVIEW_TRACKER_REX: "0",
    COMPANION_NO_SANDBOX: "1",
    GROK_COMPANION_NO_SANDBOX: "1",
    FAKE_CAPTURE_FILE: captureFile,
    [vendor.binEnv]: fakeCli,
    [vendor.stateEnv]: path.join(root, `state-${vendor.name}`),
    AGY_CONFIG_DIR: path.join(root, "agy-config"),
  };
  for (const key of STRIP_ENV) delete env[key];
  const result = spawnSync(process.execPath, [vendor.script, ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 0, `${vendor.name} exited ${result.status}: ${result.stderr}`);
  const captured = JSON.parse(fs.readFileSync(captureFile, "utf8"));
  return { result, captured, prompt: vendor.extractPrompt(captured) };
}

test("P-4.3 READ_ONLY_RULE carries the sentinel line and every required prohibition phrase", () => {
  assert.ok(READ_ONLY_RULE.startsWith("## Read-only lane rule\n"));
  const requiredPhrases = [
    "## Read-only lane rule",
    "Write nothing anywhere",
    "no HTTP POST, PUT, PATCH or DELETE",
    "no docker run, rm, exec, volume or build",
    "send no messages",
    "no ssh command that changes remote state",
    "no MCP tool that writes",
  ];
  for (const phrase of requiredPhrases) {
    assert.ok(READ_ONLY_RULE.includes(phrase), `missing required phrase: ${phrase}`);
  }
});

test("P-4.1 and P-4.2 every companion appends READ_ONLY_RULE to task --read-only and omits it from write-capable task", () => {
  const root = makeTempRepo();
  try {
    for (const vendor of VENDORS) {
      const fakeCli = writeFakeCli(root, vendor);

      const ro = runVendor(vendor, ["task", "--read-only", "x"], { root, fakeCli });
      assert.ok(
        ro.prompt.includes(READ_ONLY_RULE),
        `${vendor.name} task --read-only prompt did not contain READ_ONLY_RULE verbatim`,
      );
      assert.equal(ro.prompt, `x\n\n${READ_ONLY_RULE}`);

      const rw = runVendor(vendor, ["task", "x"], { root, fakeCli });
      assert.ok(
        !rw.prompt.includes("## Read-only lane rule"),
        `${vendor.name} write-capable task unexpectedly included the read-only sentinel`,
      );
      assert.ok(
        !rw.captured.argv.some((arg) => arg.includes("## Read-only lane rule")),
        `${vendor.name} write-capable task argv unexpectedly included the read-only sentinel`,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("P-4.4 codex review and task --read-only --resume-last carry READ_ONLY_RULE and the updated review hard rule", () => {
  const root = makeTempRepo({ dirty: true });
  try {
    const codex = VENDORS.find((v) => v.name === "codex");
    const fakeCli = writeFakeCli(root, codex);

    const rev = runVendor(codex, ["review"], { root, fakeCli });
    assert.ok(rev.prompt.includes(READ_ONLY_RULE), "codex review prompt missing READ_ONLY_RULE");
    assert.ok(
      !/the sandbox denies every write/i.test(rev.prompt),
      "codex review prompt still claims the sandbox denies every write",
    );
    assert.match(rev.prompt, /network reads are allowed/i);

    const first = runVendor(codex, ["task", "--read-only", "initial prompt"], { root, fakeCli });
    assert.ok(first.prompt.includes(READ_ONLY_RULE));

    const resumed = runVendor(codex, ["task", "--read-only", "--resume-last"], { root, fakeCli });
    assert.ok(resumed.prompt.includes("Continue from the previous session's state."));
    assert.ok(resumed.prompt.includes(READ_ONLY_RULE), "codex --resume-last default prompt missing READ_ONLY_RULE");
    assert.equal(resumed.prompt, `Continue from the previous session's state.\n\n${READ_ONLY_RULE}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("every companion review subcommand appends READ_ONLY_RULE", () => {
  const root = makeTempRepo({ dirty: true });
  try {
    for (const vendor of VENDORS) {
      const fakeCli = writeFakeCli(root, vendor);
      const rev = runVendor(vendor, ["review"], { root, fakeCli });
      assert.ok(
        rev.prompt.includes(READ_ONLY_RULE),
        `${vendor.name} review prompt missing READ_ONLY_RULE`,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
