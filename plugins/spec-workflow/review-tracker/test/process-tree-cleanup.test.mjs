// Process-group, escaped setsid/setpgid descendant, and SPEC_RALPH_PG_TAG orphan cleanup tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runGroup, stopRecorded } from "../bin/lane-iter.mjs";
import { runSession } from "../bin/decider.mjs";
import { superviseChild } from "../companions/_shared/companion-core.mjs";
import {
  PROC_TAG_ENV,
  newProcTag,
  writeTagFile,
  listProcesses,
  stopTree,
  reapTaggedOrphans,
} from "../companions/_shared/process-tree.mjs";

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitForFile(file, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const s = fs.readFileSync(file, "utf8").trim();
      if (s) return s;
    } catch {}
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${file}`);
}

test("runGroup reaps surviving group members even when the leader exits 0", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-pg-rungroup-"));
  const pidFile = path.join(dir, "bg.pid");
  const log = path.join(dir, "out.log");
  try {
    const res = await runGroup("sh", ["-c", `sleep 60 & echo $! > '${pidFile}'; exit 0`], {
      cwd: dir,
      env: process.env,
      stdout: log,
      timeoutSec: 30,
    });
    assert.equal(res.exit, 0);
    assert.equal(res.timed_out, false);
    const bgPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    assert.ok(bgPid > 1);
    await sleep(150);
    assert.equal(alive(bgPid), false, "background member in group was reaped on normal exit");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("superviseChild reaps surviving group members on normal exit (even holding pipes open)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-pg-supervise-"));
  const pidFile = path.join(dir, "bg.pid");
  try {
    const child = spawn("sh", ["-c", `sleep 60 & echo $! > '${pidFile}'; echo done; exit 0`], {
      cwd: dir,
      env: process.env,
      detached: true,
    });
    const res = await superviseChild(child, { timeoutSec: 30, label: "test-supervise", graceMs: 1000 });
    assert.equal(res.timedOut, false);
    assert.match(res.stdout, /done/);
    const bgPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    assert.ok(bgPid > 1);
    await sleep(150);
    assert.equal(alive(bgPid), false, "grandchild holding stdout open was reaped after child exit");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("decider runSession reaps surviving group members on normal exit", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-pg-decider-"));
  const pidFile = path.join(dir, "bg.pid");
  const promptFile = path.join(dir, "prompt.txt");
  const logFile = path.join(dir, "session.log");
  fs.writeFileSync(promptFile, "hi\n");
  try {
    const handle = runSession({
      command: `sleep 60 & echo $! > '${pidFile}'; exit 0`,
      cwd: dir,
      env: process.env,
      promptFile,
      logFile,
      timeoutMs: 30_000,
      graceMs: 1000,
    });
    const res = await handle.done;
    assert.equal(res.exit, 0);
    assert.equal(res.timed_out, false);
    const bgPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    assert.ok(bgPid > 1);
    await sleep(150);
    assert.equal(alive(bgPid), false, "background member in decider session was reaped on normal exit");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stopTree kills a descendant that moved into its own process group (detached/setsid)", async (t) => {
  if (!listProcesses().length) return t.skip("ps unavailable in this environment");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-pg-setsid-"));
  const escapedFile = path.join(dir, "escaped.pid");
  const leaderScript = `
    const { spawn } = require("node:child_process");
    const fs = require("node:fs");
    const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    fs.writeFileSync(${JSON.stringify(escapedFile)}, String(c.pid));
    setInterval(() => {}, 1000);
  `;
  const leader = spawn(process.execPath, ["-e", leaderScript], { detached: true, stdio: "ignore" });
  let escapedPid = null;
  try {
    escapedPid = Number(await waitForFile(escapedFile));
    assert.ok(alive(leader.pid), "leader alive");
    assert.ok(alive(escapedPid), "detached descendant alive in its own PGID");
    await stopTree({ pid: leader.pid, pgid: leader.pid, graceMs: 1500 });
    await sleep(150);
    assert.equal(alive(leader.pid), false, "leader stopped");
    assert.equal(alive(escapedPid), false, "setsid/detached descendant stopped too");
  } finally {
    try { process.kill(leader.pid, "SIGKILL"); } catch {}
    if (escapedPid) try { process.kill(escapedPid, "SIGKILL"); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stopRecorded reaps an already-orphaned (PPID=1) tagged process after its leader exited", async (t) => {
  if (!listProcesses().length) return t.skip("ps unavailable in this environment");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-pg-orphan-"));
  const orphanFile = path.join(dir, "orphan.pid");
  const pidfile = path.join(dir, "child.pid");
  const tag = newProcTag();
  const leaderScript = `
    const { spawn } = require("node:child_process");
    const fs = require("node:fs");
    const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    c.unref();
    fs.writeFileSync(${JSON.stringify(orphanFile)}, String(c.pid));
    process.exit(0);
  `;
  const leader = spawn(process.execPath, ["-e", leaderScript], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, [PROC_TAG_ENV]: tag },
  });
  let orphanPid = null;
  try {
    await new Promise((r) => leader.on("exit", r));
    orphanPid = Number(await waitForFile(orphanFile));
    await sleep(150);
    assert.equal(alive(leader.pid), false, "leader exited");
    assert.ok(alive(orphanPid), "orphan escaped into its own PGID with PPID=1");
    fs.writeFileSync(pidfile, `${leader.pid} ${leader.pid} Mon Jan  1 00:00:00 2001\n`);
    writeTagFile(pidfile, tag);
    await stopRecorded(pidfile);
    await sleep(150);
    assert.equal(alive(orphanPid), false, "tagged orphan was reaped by stopRecorded");
  } finally {
    if (orphanPid) try { process.kill(orphanPid, "SIGKILL"); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("reapTaggedOrphans kills detached orphans while keeping live keepAlive CLI and its child alive", async (t) => {
  if (!listProcesses().length) return t.skip("ps unavailable in this environment");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-pg-keepalive-"));
  const mcpFile = path.join(dir, "mcp.pid");
  const orphanFile = path.join(dir, "orphan.pid");
  const tag = newProcTag();
  const env = { ...process.env, [PROC_TAG_ENV]: tag };

  // Simulated live CLI (keepPid) with a child MCP server
  const cliScript = `
    const { spawn } = require("node:child_process");
    const fs = require("node:fs");
    const mcp = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    fs.writeFileSync(${JSON.stringify(mcpFile)}, String(mcp.pid));
    setInterval(() => {}, 1000);
  `;
  // Simulated orphaned tool subprocess (parent exits immediately -> PPID=1)
  const spawnerScript = `
    const { spawn } = require("node:child_process");
    const fs = require("node:fs");
    const o = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    o.unref();
    fs.writeFileSync(${JSON.stringify(orphanFile)}, String(o.pid));
    process.exit(0);
  `;
  const cli = spawn(process.execPath, ["-e", cliScript], { detached: true, stdio: "ignore", env });
  const spawner = spawn(process.execPath, ["-e", spawnerScript], { detached: true, stdio: "ignore", env });
  let mcpPid = null;
  let orphanPid = null;
  try {
    await new Promise((r) => spawner.on("exit", r));
    mcpPid = Number(await waitForFile(mcpFile));
    orphanPid = Number(await waitForFile(orphanFile));
    await sleep(150);
    assert.ok(alive(cli.pid) && alive(mcpPid) && alive(orphanPid), "cli, mcp, and orphan all alive before reap");

    await reapTaggedOrphans(tag, { keepPid: cli.pid, keepPgid: cli.pid, graceMs: 1500 });
    await sleep(150);

    assert.equal(alive(orphanPid), false, "detached PPID=1 orphan was reaped");
    assert.equal(alive(cli.pid), true, "keepAlive CLI stayed alive");
    assert.equal(alive(mcpPid), true, "keepAlive CLI child (MCP server) stayed alive");
  } finally {
    await stopTree({ pid: cli.pid, pgid: cli.pid, tag, graceMs: 500 });
    if (mcpPid) try { process.kill(mcpPid, "SIGKILL"); } catch {}
    if (orphanPid) try { process.kill(orphanPid, "SIGKILL"); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
