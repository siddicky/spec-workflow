#!/usr/bin/env node
// Helper for the verification-map feature `review-run-lifecycle` (docs/verification-maps-first-feature.md).
//
//   drive-review-run.mjs precondition   the review-tracker server file is readable
//   drive-review-run.mjs doctor         the server starts and completes the MCP `initialize` handshake
//   drive-review-run.mjs before|after   whether <VMAP_ROOT>/base/review-run/tracker.json exists (reads only, creates nothing)
//   drive-review-run.mjs drive          create_run over stdio; the ONLY subcommand that writes (<VMAP_ROOT>/evidence.json)
//   drive-review-run.mjs visible        evidence.json names a run_id (^r-) whose tracker.json hash still matches (reads only)
//
// Each subcommand prints one line and exits 0 only when it printed it; a failure prints nothing on stdout (drive prints
// `create_run: failed`) and exits non-zero. Each has a 20 s internal timeout.
//
// VMAP_ROOT  default <cwd>/.vmap-review-run (the working directory is /app in the container, the snapshot directory under the fake docker)
// VMAP_SERVER  default: the server beside this file (../server/review-tracker.mjs), so the helper runs the same in a copy and in a checkout
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.VMAP_ROOT || path.join(process.cwd(), ".vmap-review-run"));
const SERVER = path.resolve(process.env.VMAP_SERVER || path.join(HERE, "..", "server", "review-tracker.mjs"));
const BASE_DIR = path.join(ROOT, "base");
const TRACKER = path.join(BASE_DIR, "review-run", "tracker.json");
const EVIDENCE = path.join(ROOT, "evidence.json");
const TIMEOUT_MS = 20_000;
const RUN_ID = /^r-/;

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const fail = (message, code = 1) => { console.error(`drive-review-run: ${message}`); process.exit(code); };

// A minimal MCP stdio client: newline-delimited JSON-RPC, as the server reads it.
function startServer() {
  const child = spawn("node", [SERVER], {
    env: { ...process.env, REVIEW_TRACKER_STATE_DIR: path.join(ROOT, "state") },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const waiting = new Map();
  let buffer = "";
  let stderr = "";
  let exited = false;
  const rejectAll = (reason) => { for (const w of waiting.values()) w.reject(new Error(reason)); waiting.clear(); };
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      const w = waiting.get(message.id);
      if (w) { waiting.delete(message.id); w.resolve(message); }
    }
  });
  child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-400); });
  child.on("error", (err) => { exited = true; rejectAll(`server did not start: ${err.message}`); });
  child.on("exit", (code) => { exited = true; rejectAll(`server exited (${code}) ${stderr.trim()}`); });
  child.stdin.on("error", () => {});
  let nextId = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    if (exited) return reject(new Error("server is not running"));
    const id = ++nextId;
    waiting.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const initialize = async () => {
    const reply = await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "drive-review-run", version: "1" } });
    if (reply.error || !reply.result) throw new Error(`initialize failed: ${JSON.stringify(reply.error ?? reply).slice(0, 200)}`);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  };
  const stop = () => new Promise((resolve) => {
    if (exited) return resolve();
    child.once("exit", () => resolve());
    child.kill();
  });
  return { call, initialize, stop };
}

// Run `body(server)` against a started server under the 20 s limit; always stop the server before returning.
async function withServer(body) {
  const server = startServer();
  const timer = new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out after ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS).unref());
  try {
    return await Promise.race([(async () => { await server.initialize(); return body(server); })(), timer]);
  } finally {
    await server.stop();
  }
}

const trackerHash = () => { try { return sha256(fs.readFileSync(TRACKER)); } catch { return null; } };

const commands = {
  precondition() {
    try { fs.accessSync(SERVER, fs.constants.R_OK); } catch { fail(`the server file ${SERVER} is not readable`); }
    console.log("review-tracker server: present");
  },

  async doctor() {
    await withServer(async () => {});
    console.log("review-tracker: initialize ok");
  },

  // before and after: the same code; nothing is created
  before() { console.log(`review-run tracker.json: ${fs.existsSync(TRACKER) ? "present" : "absent"}`); },
  after() { console.log(`review-run tracker.json: ${fs.existsSync(TRACKER) ? "present" : "absent"}`); },

  // the only writer
  async drive() {
    let runId = null;
    try {
      runId = await withServer(async (server) => {
        const reply = await server.call("tools/call", { name: "create_run", arguments: { name: "vmap-review-run", lanes: ["codex"], base_dir: BASE_DIR, mode: "adversary" } });
        if (reply.error || reply.result?.isError) return null;
        const text = reply.result?.content?.find((c) => c?.type === "text")?.text;
        try { return JSON.parse(text)?.run_id ?? null; } catch { return null; }
      });
    } catch (err) {
      console.error(`drive-review-run: ${err.message}`);
    }
    const hash = trackerHash();
    if (typeof runId !== "string" || !RUN_ID.test(runId) || hash === null) {
      console.log("create_run: failed");
      process.exit(1);
    }
    fs.mkdirSync(ROOT, { recursive: true });
    fs.writeFileSync(EVIDENCE, JSON.stringify({ run_id: runId, tracker_json_sha256: hash }, null, 2) + "\n");
    console.log("create_run: ok");
  },

  // read only
  visible() {
    let evidence;
    try { evidence = JSON.parse(fs.readFileSync(EVIDENCE, "utf8")); } catch { fail("evidence.json is missing or not JSON"); }
    const hash = trackerHash();
    if (typeof evidence?.run_id !== "string" || !RUN_ID.test(evidence.run_id)) fail("evidence.json holds no run_id matching ^r-");
    if (hash === null || evidence.tracker_json_sha256 !== hash) fail("tracker.json does not match the recorded hash");
    console.log("create_run run_id: recorded");
  },
};

const sub = process.argv[2];
if (!Object.hasOwn(commands, sub)) fail(`usage: drive-review-run.mjs ${Object.keys(commands).join("|")}`, 2);
try {
  await commands[sub]();
} catch (err) {
  fail(err.message);
}
