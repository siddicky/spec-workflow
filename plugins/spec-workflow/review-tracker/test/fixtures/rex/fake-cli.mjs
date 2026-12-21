#!/usr/bin/env node
// Fake claude / codex / grok / muse for test-rex.sh. Headless (claude -p / codex exec / grok --output-format json / muse exec) prints what the real CLI prints; interactive
// (inside a fake Rex block) reports the end of its turn the way the real TUI does — claude: the Stop hook from --settings,
// codex: the notify program from --config (a session-title turn first, as codex's TUI does), grok: the Stop hook from
// $GROK_HOME/hooks, muse: the Stop hook from -c managed_hooks_path — then stays open like a
// live session. FAKE_MODE: answer (default) | exit (exits 3 without answering) | hang (never answers).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const kind = path.basename(process.argv[1]).replace(/\.mjs$/, "");
const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE || "answer";
const ANSWER = "review body\nVERDICT: SHIP";
if (process.env.FAKE_CLI_LOG) fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify({ kind, args, rex: Boolean(process.env.SPEC_LANE_META), child: process.env.CLAUDE_CODE_CHILD_SESSION ?? null }) + "\n");
const prompt = args.includes("--") ? args[args.indexOf("--") + 1] : null;
const stayOpen = () => setInterval(() => {}, 1000);

if (kind === "claude" && args.includes("-p")) {
  process.stdin.resume();
  process.stdin.on("end", () => process.stdout.write(JSON.stringify({ result: ANSWER, session_id: "s-headless", usage: { input_tokens: 1, output_tokens: 1 } })));
} else if (kind === "codex" && args[0] === "sandbox") {
  // codex-companion's permission-profile preflight (`codex sandbox -c ... -- true`): the profile is accepted
  process.exit(0);
} else if (kind === "codex" && args[0] === "exec") {
  process.stdin.resume();
  process.stdin.on("end", () => {
    process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "t-headless" }) + "\n");
    process.stdout.write(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: ANSWER } }) + "\n");
    process.stdout.write(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }) + "\n");
  });
} else if (kind === "grok" && args.includes("--output-format")) {
  process.stdout.write(JSON.stringify({ text: ANSWER, stopReason: "end_turn", sessionId: "g-headless" }));
} else if (kind === "muse" && args[0] === "exec") {
  process.stdout.write(ANSWER + "\n");
} else if (process.env.FAKE_DELAY_MS && !process.env.FAKE_DELAYED) {
  // answer later: re-run this fake after the delay, as a TUI that is still busy
  process.env.FAKE_DELAYED = "1";
  setTimeout(() => { spawnSync(process.execPath, [process.argv[1], ...args], { stdio: "inherit", env: process.env }); }, Number(process.env.FAKE_DELAY_MS));
  stayOpen();
} else if (mode === "exit") {
  process.exit(3);
} else if (mode === "hang") {
  stayOpen();
} else if (kind === "claude") {
  const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
  const hook = settings.hooks.Stop[0].hooks[0].command;
  const sid = args[args.indexOf("--session-id") + 1];
  spawnSync("/bin/sh", ["-c", hook], { input: JSON.stringify({ hook_event_name: "Stop", session_id: sid, transcript_path: "/nonexistent", last_assistant_message: prompt ? ANSWER : "" }) });
  stayOpen();
} else if (kind === "codex") {
  const cfg = args.filter((a, i) => args[i - 1] === "--config");
  const notify = JSON.parse(cfg.find((c) => c.startsWith("notify=")).slice(7));
  const tell = (p) => spawnSync(notify[0], [...notify.slice(1), JSON.stringify(p)]);
  tell({ type: "agent-turn-complete", "thread-id": "t-live", "input-messages": ["Generate a concise, single-line task title of at most 36 characters"], "last-assistant-message": '{"title":"x"}' });
  if (mode === "nonotify") {
    // no notify for the real turn: the answer is only in the rollout file, next to an older turn's answer
    const d = new Date();
    const dir = path.join(process.env.CODEX_HOME, "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
    fs.mkdirSync(dir, { recursive: true });
    const ev = (ts, msg) => JSON.stringify({ timestamp: ts, type: "event_msg", payload: { type: "task_complete", last_agent_message: msg } });
    fs.writeFileSync(path.join(dir, "rollout-x-t-live.jsonl"), [ev("2020-01-01T00:00:00Z", "an earlier turn's answer"), ev(new Date().toISOString(), ANSWER)].join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "rollout-y-t-other.jsonl"), ev(new Date().toISOString(), "another lane's answer") + "\n");
  } else tell({ type: "agent-turn-complete", "thread-id": "t-live", "input-messages": [prompt], "last-assistant-message": ANSWER });
  stayOpen();} else if (kind === "grok") {
  const hookFile = path.join(process.env.GROK_HOME, "hooks", "spec-workflow-lane.json");
  const hook = JSON.parse(fs.readFileSync(hookFile, "utf8")).hooks.Stop[0].hooks[0].command;
  const sid = args[args.indexOf("--session-id") + 1] ?? args[args.indexOf("--resume") + 1];
  const payload = mode === "stopfail" ? { hook_event_name: "StopFailure", session_id: sid } : { hook_event_name: "Stop", session_id: sid, last_assistant_message: ANSWER };
  spawnSync("/bin/sh", ["-c", hook], { input: JSON.stringify(payload), env: process.env });
  stayOpen();
} else if (kind === "muse") {
  const cfg = args[args.indexOf("-c") + 1];
  const hooks = JSON.parse(fs.readFileSync(JSON.parse(cfg.slice(cfg.indexOf("=") + 1)), "utf8"));
  const hook = hooks.hooks.Stop[0].hooks[0].command;
  spawnSync("/bin/sh", ["-c", hook], { input: JSON.stringify({ hook_event_name: "Stop", session_id: "m-live", last_assistant_message: ANSWER }) });
  stayOpen();
}
