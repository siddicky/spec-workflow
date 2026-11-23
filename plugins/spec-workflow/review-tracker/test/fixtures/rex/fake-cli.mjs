#!/usr/bin/env node
// Fake claude / codex for test-rex.sh. Headless (claude -p / codex exec) prints what the real CLI prints; interactive
// (inside a fake Rex block) reports the end of its turn the way the real TUI does — claude: the Stop hook from --settings,
// codex: the notify program from --config (a session-title turn first, as codex's TUI does) — then stays open like a
// live session. FAKE_MODE: answer (default) | exit (exits 3 without answering) | hang (never answers).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const kind = path.basename(process.argv[1]).replace(/\.mjs$/, "");
const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE || "answer";
const ANSWER = "review body\nVERDICT: SHIP";
if (process.env.FAKE_CLI_LOG) fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify({ kind, args, rex: Boolean(process.env.SPEC_LANE_META) }) + "\n");
const prompt = args.includes("--") ? args[args.indexOf("--") + 1] : null;
const stayOpen = () => setInterval(() => {}, 1000);

if (kind === "claude" && args.includes("-p")) {
  process.stdin.resume();
  process.stdin.on("end", () => process.stdout.write(JSON.stringify({ result: ANSWER, session_id: "s-headless", usage: { input_tokens: 1, output_tokens: 1 } })));
} else if (kind === "codex" && args[0] === "exec") {
  process.stdin.resume();
  process.stdin.on("end", () => {
    process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "t-headless" }) + "\n");
    process.stdout.write(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: ANSWER } }) + "\n");
    process.stdout.write(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }) + "\n");
  });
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
  tell({ type: "agent-turn-complete", "thread-id": "t-live", "input-messages": [prompt], "last-assistant-message": ANSWER });
  stayOpen();
}
