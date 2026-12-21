// agy companion, lane-mcp, model-config, router, and review-tracker integration tests (fake AGY_BIN; no paid calls).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const COMPANION = path.join(here, "../companions/agy/0.1.0/scripts/agy-companion.mjs");

const { parseAgyStream, judgeRun, readOnlySettings, stageWorktreeMcp, transcriptUsage, agyHookConfig, pickAgyEvents } = await import(COMPANION);
const { ensureAgyLaneServer } = await import("../companions/_shared/lane-mcp.mjs");
const { READ_ONLY_RULE } = await import("../companions/_shared/read-only-rule.mjs");
const { resolveModelConfig } = await import("../server/model-config.mjs");
const { effortError } = await import("../server/prompts.mjs");
const { defaultMenu, validateMenu, questions, replayDecision } = await import("../server/router.mjs");

const ANSWER = "review body\nVERDICT: SHIP";
const CONV_ID = "11111111-2222-4333-8444-555555555555";
const STREAM_OK = [
  { event: "init", conversation_id: CONV_ID, init: { model: "gemini-4-neon-medium", permission_mode: "always-proceed" } },
  { event: "step_update", step_update: { conversation_id: CONV_ID, step_index: 0, state: "DONE", step_type: "user_input" } },
  { event: "step_update", step_update: { conversation_id: CONV_ID, step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "review body\n" } },
  { event: "step_update", step_update: { conversation_id: CONV_ID, step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "VERDICT: SHIP" } },
  {
    event: "result",
    result: {
      conversation_id: CONV_ID,
      status: "SUCCESS",
      response: ANSWER,
      duration_seconds: 1.2,
      num_turns: 1,
      usage: { input_tokens: 100, output_tokens: 20, thinking_tokens: 5, cache_read_tokens: 0, total_tokens: 120 },
    },
  },
].map((x) => JSON.stringify(x) + "\n").join("");

function makeTempRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-comp-"));
  const init = spawnSync("git", ["init", "-q", root], { encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  return root;
}

function runCompanion(args, { fakeScript, envExtra = {}, cwd } = {}) {
  const root = cwd || makeTempRepo();
  const fake = path.join(root, "fake-agy");
  fs.writeFileSync(fake, fakeScript, { mode: 0o700 });
  const env = {
    ...process.env,
    PATH: "/usr/bin:/bin",
    REVIEW_TRACKER_REX: "0",
    COMPANION_NO_SANDBOX: "1",
    AGY_BIN: fake,
    AGY_PLUGIN_STATE_DIR: path.join(root, "state"),
    AGY_CONFIG_DIR: path.join(root, "agy-config"),
    ...envExtra,
  };
  for (const key of ["NODE_TEST_CONTEXT", "REX_BLOCK", "REX_SERVER", "SPEC_LANE_META", "CLUESTACK_SESSION"]) delete env[key];
  const r = spawnSync(process.execPath, [COMPANION, ...args], { cwd: root, env, encoding: "utf8", timeout: 10000 });
  return { r, root };
}

test("parseAgyStream and judgeRun handle stream-json, telemetry, errors, truncation, and timeout", () => {
  const parsed = parseAgyStream(STREAM_OK);
  assert.equal(parsed.conversationId, CONV_ID);
  assert.equal(parsed.status, "SUCCESS");
  assert.equal(parsed.response, ANSWER);
  assert.equal(parsed.model, "gemini-4-neon-medium");
  assert.equal(parsed.usage.total_tokens, 120);

  const ok = judgeRun({ code: 0, signal: null, stdout: STREAM_OK, stderr: "", timedOut: false }, 60);
  assert.equal(ok.code, 0);
  assert.equal(ok.text, ANSWER);
  assert.ok(ok.notes.some((n) => n.startsWith("SPEC_FLOW_TELEMETRY ") && n.includes('"provider":"agy"')));

  const errEnv = JSON.stringify({ event: "result", result: { conversation_id: "", status: "ERROR", response: "", error: "bad model" } });
  const errRes = judgeRun({ code: 0, signal: null, stdout: errEnv, stderr: "", timedOut: false }, 60);
  assert.equal(errRes.code, 1);
  assert.ok(errRes.notes.some((n) => n.includes("status=ERROR: bad model")));

  const truncated = judgeRun({ code: 0, signal: null, stdout: '{"event":"init","conversation_id":"x"}\n', stderr: "", timedOut: false }, 60);
  assert.equal(truncated.code, 1);
  assert.ok(truncated.notes.some((n) => n.includes("without a stream-json result event")));

  const timedOut = judgeRun({ code: null, signal: "SIGTERM", stdout: "", stderr: "", timedOut: true }, 30);
  assert.equal(timedOut.code, 124);

  const failed = judgeRun({ code: 7, signal: null, stdout: "", stderr: "boom", timedOut: false }, 60);
  assert.equal(failed.code, 7);
});

test("agy-companion task --read-only sends stream-json stdin, passes read-only settings, emits telemetry, and supports --resume-last", () => {
  const root = makeTempRepo();
  const capturedPath = path.join(root, "captured.json");
  try {
    const fakeScript = `#!${process.execPath}
const fs = require("node:fs");
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { stdin += d; });
process.stdin.on("end", () => {
  fs.writeFileSync(${JSON.stringify(capturedPath)}, JSON.stringify({ argv: process.argv.slice(2), stdin }));
  const text = ${JSON.stringify(STREAM_OK)};
  const mid = Math.floor(text.length / 2);
  process.stdout.write(text.slice(0, mid), () => {
    setTimeout(() => process.stdout.write(text.slice(mid)), 5);
  });
});
`;
    const { r } = runCompanion(["task", "--read-only", "--model", "gemini-4-neon-high", "--effort", "high", "Review this diff"], { fakeScript, cwd: root });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, ANSWER);
    const telLine = r.stderr.split("\n").find((l) => l.startsWith("SPEC_FLOW_TELEMETRY "));
    assert.ok(telLine, r.stderr);
    const tel = JSON.parse(telLine.slice("SPEC_FLOW_TELEMETRY ".length));
    assert.equal(tel.provider, "agy");
    assert.equal(tel.usage.input_tokens, 100);

    const cap = JSON.parse(fs.readFileSync(capturedPath, "utf8"));
    assert.ok(cap.argv.includes("--input-format") && cap.argv.includes("stream-json"));
    assert.ok(cap.argv.includes("--output-format"));
    assert.ok(cap.argv.includes("--disable-slash-commands"));
    assert.equal(cap.argv[cap.argv.indexOf("--model") + 1], "gemini-4-neon-high");
    assert.equal(cap.argv[cap.argv.indexOf("--effort") + 1], "high");
    const settings = JSON.parse(cap.argv[cap.argv.indexOf("--settings") + 1]);
    assert.equal(settings.toolPermission, "always-proceed");
    assert.ok(settings.permissions.deny.includes("write_file(*)"));
    // COMPANION_NO_SANDBOX=1 simulates no OS sandbox (e.g., Linux): shell execution must also be denied.
    assert.ok(settings.permissions.deny.includes("command(*)"));
    assert.ok(settings.permissions.deny.includes("unsandboxed(*)"));
    assert.match(r.stderr, /no OS read-only sandbox active; denying shell commands/);
    const msg = JSON.parse(cap.stdin.trim());
    // a read-only task carries the shared read-only lane rule after the caller's prompt
    assert.deepEqual(msg, { event: "user", message: { content: `Review this diff\n\n${READ_ONLY_RULE}` } });

    // --resume-last picks up the persisted conversation_id
    const { r: r2 } = runCompanion(["task", "--read-only", "--resume-last", "Follow up"], { fakeScript, cwd: root });
    assert.equal(r2.status, 0, r2.stderr);
    const cap2 = JSON.parse(fs.readFileSync(capturedPath, "utf8"));
    assert.equal(cap2.argv[cap2.argv.indexOf("--conversation") + 1], CONV_ID);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("agy-companion enforces SPEC_APPROVED_MODEL/EFFORT and stages/cleans --mcp-config in --full-access", () => {
  const root = makeTempRepo();
  const qaMcp = path.join(root, "qa-mcp.json");
  fs.writeFileSync(qaMcp, JSON.stringify({ mcpServers: { playwright: { command: "npx", args: [] } } }));
  const seenMcpPath = path.join(root, "seen-mcp.txt");
  try {
    const fakeScript = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
process.stdin.resume();
process.stdin.on("end", () => {
  const staged = path.join(process.cwd(), ".agents", "mcp_config.json");
  fs.writeFileSync(${JSON.stringify(seenMcpPath)}, fs.existsSync(staged) ? "present" : "missing");
  process.stdout.write(${JSON.stringify(STREAM_OK)});
});
`;
    // Approved mismatch refused before spawning
    const { r: bad } = runCompanion(["task", "--full-access", "--model", "gemini-4-neon-low", "Do work"], {
      fakeScript,
      cwd: root,
      envExtra: { SPEC_APPROVED_MODEL: "gemini-4-neon-high" },
    });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /model mismatch/);

    // --full-access stages .agents/mcp_config.json and removes it after exit
    const { r: ok } = runCompanion(["task", "--full-access", "--mcp-config", qaMcp, "Do work"], { fakeScript, cwd: root });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(fs.readFileSync(seenMcpPath, "utf8"), "present");
    assert.equal(fs.existsSync(path.join(root, ".agents", "mcp_config.json")), false, "staged mcp_config.json must be cleaned up");

    // Existing non-conflicting .agents/mcp_config.json: merges both configs and restores exact original bytes on exit
    const agentsDir = path.join(root, ".agents");
    const targetMcp = path.join(agentsDir, "mcp_config.json");
    fs.mkdirSync(agentsDir, { recursive: true });
    const origRaw = JSON.stringify({ mcpServers: { projectTool: { command: "node", args: ["tool.mjs"] } } }, null, 2) + "\n";
    fs.writeFileSync(targetMcp, origRaw);
    const seenMergedPath = path.join(root, "seen-merged.json");
    const mergeScript = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
process.stdin.resume();
process.stdin.on("end", () => {
  fs.copyFileSync(path.join(process.cwd(), ".agents", "mcp_config.json"), ${JSON.stringify(seenMergedPath)});
  process.stdout.write(${JSON.stringify(STREAM_OK)});
});
`;
    const { r: mergedRun } = runCompanion(["task", "--full-access", "--mcp-config", qaMcp, "Do work"], { fakeScript: mergeScript, cwd: root });
    assert.equal(mergedRun.status, 0, mergedRun.stderr);
    const seenMerged = JSON.parse(fs.readFileSync(seenMergedPath, "utf8"));
    assert.deepEqual(Object.keys(seenMerged.mcpServers).sort(), ["playwright", "projectTool"]);
    assert.equal(fs.readFileSync(targetMcp, "utf8"), origRaw, "original .agents/mcp_config.json must be restored byte-for-byte");

    // Conflicting server name in existing .agents/mcp_config.json fails loudly instead of silently skipping QA config
    const conflictRaw = JSON.stringify({ mcpServers: { playwright: { command: "other-bin", args: ["--custom"] } } }, null, 2) + "\n";
    fs.writeFileSync(targetMcp, conflictRaw);
    const { r: conflictRun } = runCompanion(["task", "--full-access", "--mcp-config", qaMcp, "Do work"], { fakeScript: mergeScript, cwd: root });
    assert.equal(conflictRun.status, 1);
    assert.match(conflictRun.stderr, /conflicts with existing .* on server\(s\): playwright/);
    assert.equal(fs.readFileSync(targetMcp, "utf8"), conflictRaw, "conflicting config must remain untouched");

    // Malformed existing .agents/mcp_config.json fails explicitly
    fs.writeFileSync(targetMcp, "{bad json");
    assert.throws(() => stageWorktreeMcp(root, qaMcp), /cannot merge QA MCP config/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("agy-companion read-only sandbox denies repo writes on macOS", { skip: process.platform !== "darwin" || !fs.existsSync("/usr/bin/sandbox-exec") }, () => {
  const root = makeTempRepo();
  const target = path.join(root, "escape.txt");
  try {
    const fakeScript = `#!${process.execPath}
const fs = require("node:fs");
process.stdin.resume();
process.stdin.on("end", () => {
  let blocked = false;
  try { fs.writeFileSync(${JSON.stringify(target)}, "nope"); } catch { blocked = true; }
  const out = JSON.stringify({ event: "result", result: { conversation_id: "${CONV_ID}", status: "SUCCESS", response: blocked ? "BLOCKED" : "WROTE" } }) + "\\n";
  process.stdout.write(out);
});
`;
    const { r } = runCompanion(["task", "--read-only", "Try write"], {
      fakeScript,
      cwd: root,
      envExtra: { COMPANION_NO_SANDBOX: "0" },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "BLOCKED");
    assert.equal(fs.existsSync(target), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("ensureAgyLaneServer registers spec-lane once and caches stamp", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-mcp-"));
  try {
    const agyConfig = path.join(root, "agy-config");
    const stateDir = path.join(root, "state");
    fs.mkdirSync(agyConfig, { recursive: true });
    const mcpFile = path.join(root, "lane-mcp.json");
    const laneCfg = path.join(root, "lane.json");
    const serverPath = "/fake/review-tracker.mjs";
    fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { "spec-lane": { command: process.execPath, args: [serverPath, "--lane"] } } }));
    fs.writeFileSync(laneCfg, JSON.stringify({ mcp_config: mcpFile, servers: [] }));

    const logFile = path.join(root, "calls.log");
    const regFile = path.join(agyConfig, "mcp_config.json");
    const fakeBin = path.join(root, "fake-agy");
    fs.writeFileSync(fakeBin, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, args.join(" ") + "\\n");
if (args[0] === "mcp" && args[1] === "list") {
  const txt = fs.existsSync(${JSON.stringify(regFile)}) ? fs.readFileSync(${JSON.stringify(regFile)}, "utf8") : "";
  process.stdout.write(txt);
  process.exit(0);
}
if (args[0] === "mcp" && args[1] === "add") {
  fs.writeFileSync(${JSON.stringify(regFile)}, JSON.stringify({ name: args[2], args: args.slice(3) }));
  process.exit(0);
}
process.exit(0);
`, { mode: 0o700 });

    const logs = [];
    const env = { SPEC_LANE_CONFIG: laneCfg, AGY_CONFIG_DIR: agyConfig, AGY_PLUGIN_STATE_DIR: stateDir };
    ensureAgyLaneServer(fakeBin, (s) => logs.push(s), env);
    assert.ok(logs.some((l) => l.includes("registered MCP server spec-lane")));
    const callsAfterFirst = fs.readFileSync(logFile, "utf8").trim().split("\n").length;

    // Second call with unchanged config hits stamp cache and spawns nothing
    ensureAgyLaneServer(fakeBin, (s) => logs.push(s), env);
    const callsAfterSecond = fs.readFileSync(logFile, "utf8").trim().split("\n").length;
    assert.equal(callsAfterSecond, callsAfterFirst);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("model-config, prompts, routing menu, and Rex event helpers support agy", () => {
  assert.equal(effortError("agy", "high"), null);
  assert.equal(effortError("agy-blind", "xhigh"), null);
  assert.match(effortError("agy", "ultra"), /must be one of/);

  const buildCfg = resolveModelConfig("build", "agy", {}, {});
  assert.equal(buildCfg.model, "gemini-4-neon-high");
  const planCfg = resolveModelConfig("plan", "agy", {}, {});
  assert.equal(planCfg.model, "gemini-4-carbon-high");
  assert.equal(planCfg.effort, "high");

  const def = defaultMenu();
  assert.ok(Array.isArray(def.agy) && def.agy.length === 3);
  const validWithAgy = validateMenu(def, { effortError, vendors: ["agy", "codex"] });
  assert.equal(validWithAgy.ok, true, validWithAgy.error);

  // Backwards compatibility: minimal effort-only menu without agy still validates when agy is not reached
  const minimal = { claude: def.claude, codex: def.codex };
  const validMinimal = validateMenu(minimal, { effortError, vendors: ["claude", "codex"] });
  assert.equal(validMinimal.ok, true, validMinimal.error);
  const missingAgy = validateMenu(minimal, { effortError, vendors: ["agy", "codex"] });
  assert.equal(missingAgy.ok, false);
  assert.match(missingAgy.error, /routing_menu\.agy/);

  // Rex hook config, event picking, and transcript usage telemetry
  const hk = agyHookConfig("/tmp/turn-end.mjs", "/usr/bin/node");
  assert.ok(Array.isArray(hk.Stop) && hk.Stop[0].command.includes("SPEC_LANE_TURN_END"));
  const tDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-usage-"));
  try {
    const tFile = path.join(tDir, "transcript.jsonl");
    fs.writeFileSync(tFile, [
      JSON.stringify({ step_index: 1, step_type: "agent_response", usage: { input_tokens: 40, output_tokens: 10, thinking_tokens: 4, cache_read_tokens: 0, total_tokens: 50 } }),
      JSON.stringify({ step_index: 1, step_type: "agent_response", usage: { input_tokens: 40, output_tokens: 10, thinking_tokens: 4, cache_read_tokens: 0, total_tokens: 50 } }),
      JSON.stringify({ stepIdx: 2, step_type: "agent_response", usage: { inputTokens: 60, outputTokens: 15, thinkingTokens: 6, cacheReadTokens: 20, totalTokens: 75 } }),
    ].join("\n") + "\n");
    assert.deepEqual(transcriptUsage(tFile), {
      input_tokens: 100,
      output_tokens: 25,
      thinking_tokens: 10,
      cache_read_tokens: 20,
      total_tokens: 125,
    });
    const picked = pickAgyEvents([{ hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", lastAssistantMessage: "DONE", conversationId: CONV_ID, transcriptPath: tFile }]);
    assert.equal(picked.status, "SUCCESS");
    assert.equal(picked.finalMessage, "DONE");
    assert.deepEqual(picked.usage, {
      input_tokens: 100,
      output_tokens: 25,
      thinking_tokens: 10,
      cache_read_tokens: 20,
      total_tokens: 125,
    });
    // Feeding Rex-shaped result envelope into judgeRun emits SPEC_FLOW_TELEMETRY
    const rexEnvelope = JSON.stringify({ event: "result", result: { conversation_id: CONV_ID, status: "SUCCESS", response: picked.finalMessage, usage: picked.usage } }) + "\n";
    const judged = judgeRun({ code: 0, signal: null, stdout: rexEnvelope, stderr: "", timedOut: false }, 60);
    assert.equal(judged.code, 0);
    assert.ok(judged.notes.some((n) => n.startsWith("SPEC_FLOW_TELEMETRY ") && n.includes('"input_tokens":100')));
  } finally {
    fs.rmSync(tDir, { recursive: true, force: true });
  }

  // Read-only settings: sandboxed allows shell under OS sandbox, unsandboxed denies command(*) and unsandboxed(*)
  assert.deepEqual(readOnlySettings("/repo", { sandboxed: true }).permissions.deny, ["write_file(*)"]);
  assert.deepEqual(readOnlySettings("/repo", { sandboxed: false }).permissions.deny, ["write_file(*)", "command(*)", "unsandboxed(*)"]);
});

test("effort-only router keeps agy provider and model family fixed while syncing intra-family effort suffixes", () => {
  const menu = defaultMenu();
  const q = questions();
  const legendOf = (name) => Object.fromEntries(q[name].criteria.map((c, i) => [String(i), c]));
  const score = (name, val) => ({
    type: "score",
    score: val,
    confidence: 0.95,
    legend: legendOf(name),
    probabilities: { "0": 0, "1": 0, "2": 0, "3": 0, "4": 1 },
  });
  const neonHigh = {
    point: "executor",
    role: "executor",
    mode: "live",
    effort_only: true,
    policy_version: "routing-policy-v1",
    fixed_choice: { vendor: "agy", model: "gemini-4-neon-high", effort: "high", tier: null },
    facts: { protected: false, streak: 0, iteration: 1, replan: false, prev_tier: null, min_tier: null, fixed_reason: null, locked_vendor: null, tests_docs_only: false, changed_lines: 200 },
    answers: {
      complexity: score("complexity", 4),
      capability_deserved: score("capability_deserved", 4),
      needs_deep_reasoning: { type: "noul", noul: 0.9 },
      touches_stakes: { type: "noul", noul: 0.1 },
    },
    routed: { vendor: "agy", model: "gemini-4-neon-xhigh", effort: "xhigh", tier: "high" },
    ran: { vendor: "agy", model: "gemini-4-neon-xhigh", effort: "xhigh", tier: "high" },
  };
  const replayed = replayDecision(neonHigh, null, { menu });
  assert.equal(replayed.fallback, null, JSON.stringify(replayed));
  assert.equal(replayed.routed.vendor, "agy");
  assert.equal(replayed.routed.model, "gemini-4-neon-xhigh");
  assert.equal(replayed.routed.effort, "xhigh");
  assert.equal(replayed.ran.vendor, "agy");
  assert.equal(replayed.ran.model, "gemini-4-neon-xhigh");
  assert.equal(replayed.trace.vendor_reason, "configured provider");

  // Carbon flagship uses low/medium/high ladder and never switches to neon or requests xhigh
  const carbonStd = {
    ...neonHigh,
    point: "plan_review",
    role: "discover",
    fixed_choice: { vendor: "agy", model: "gemini-4-carbon-high", effort: "high", tier: null },
    facts: { ...neonHigh.facts, iteration: null },
    answers: {
      complexity: score("complexity", 2),
      capability_deserved: score("capability_deserved", 2),
      needs_deep_reasoning: { type: "noul", noul: 0.1 },
      touches_stakes: { type: "noul", noul: 0.1 },
    },
  };
  const replayedCarbon = replayDecision(carbonStd, null, { menu });
  assert.equal(replayedCarbon.fallback, null);
  assert.equal(replayedCarbon.routed.vendor, "agy");
  assert.equal(replayedCarbon.routed.model, "gemini-4-carbon-medium");
  assert.equal(replayedCarbon.routed.effort, "medium");
});

test("review-tracker create_run and assign_task resolve agy companion and idle timeout", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-rt-"));
  try {
    Object.assign(process.env, {
      REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
      REVIEW_TRACKER_NO_STDIO: "1",
      REVIEW_TRACKER_REX: "0",
      REVIEW_TRACKER_NO_FSYNC: "1",
      REVIEW_TRACKER_COMPANION_ROOT: path.join(here, "../companions"),
    });
    const { tools } = await import("../server/review-tracker.mjs");
    const base = path.join(root, "run");
    fs.mkdirSync(base, { recursive: true });
    const created = tools.create_run.run({ name: "agy-test", lanes: [{ lane: "agy-blind", role: "discover" }], base_dir: base });
    const prompt = path.join(base, "p.md");
    fs.writeFileSync(prompt, "review prompt\n");
    const assigned = tools.assign_task.run({ run_id: created.run_id, lane: "agy-blind", prompt_file: prompt });
    assert.match(assigned.command, /agy-companion\.mjs/);
    assert.match(assigned.command, /--idle-timeout-sec 900/);
    assert.match(assigned.command, /SPEC_LANE_CONFIG=/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
