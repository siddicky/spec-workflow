// KNOWN-ISSUES "Lanes as Rex sessions" #10: a stop is decided on the process group, not the recorded pid alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stopRecorded } from "../bin/lane-iter.mjs";

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("a member that outlives the recorded pid and ignores SIGTERM is still killed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-stop-"));
  const memberFile = path.join(dir, "member.pid");
  // the leader starts a TERM-immune member in its group and exits at once
  const leader = spawn("sh", ["-c", `(trap '' TERM; exec sleep 60) & echo $! > '${memberFile}'; exit 0`], { detached: true, stdio: "ignore" });
  const record = path.join(dir, "child.pid");
  fs.writeFileSync(record, `${leader.pid} ${leader.pid} Mon Jan  1 00:00:00 2001\n`);
  await new Promise((r) => leader.on("exit", r));
  for (let i = 0; i < 50 && !fs.existsSync(memberFile); i++) await new Promise((r) => setTimeout(r, 50));
  const member = Number(fs.readFileSync(memberFile, "utf8"));
  assert.ok(alive(member), "the member runs after its leader exited");
  await stopRecorded(record);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!alive(member), "the member was killed");
});
