import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const recorder = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);
const preload = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;

test("P-12.3 a lock left by a recorder that died acquiring it is never taken over; no attempt is recorded until the operator deletes it", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".guard-lock-recovery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tracker = path.join(root, "tracker.json");
  const knownIssues = path.join(root, "demo.known-issues.md");
  const lock = path.join(root, "demo.guards.lock");
  const args = [recorder, root, "demo", "KI-1", path.join(root, "missing-model"), tracker];

  fs.writeFileSync(tracker, JSON.stringify({
    slug: "demo", status: "closed", outcome: "complete",
  }));
  fs.writeFileSync(knownIssues, "| KI-1 | plan | a | a | a | guarded 2026-11-01 |\n");

  const crash = preload(`
    import fs from "node:fs";
    const open = fs.openSync;
    fs.openSync = (file, flags, ...args) => {
      const fd = open(file, flags, ...args);
      if (file === ${JSON.stringify(lock)} && flags === "wx") process.exit(91);
      return fd;
    };
  `);
  const interrupted = spawnSync(process.execPath, ["--import", crash, ...args], {
    encoding: "utf8", timeout: 6000,
  });
  assert.ifError(interrupted.error);
  assert.ok([2, 91].includes(interrupted.status), interrupted.stderr);

  // the interrupted recorder died while taking the lock: it recorded no attempt
  const entry = path.join(root, "demo.guards.evidence", "KI-1");
  assert.equal(fs.existsSync(entry), false, "the interrupted recorder left no attempt");
  // the abandoned lock is never taken over: the retry records no attempt, publishes nothing, and names the lock to delete
  assert.ok(fs.existsSync(lock), "the interrupted recorder left its lock");
  const retry = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 6000 });
  assert.ifError(retry.error);
  assert.equal(retry.status, 2, retry.stderr);
  assert.match(retry.stderr, new RegExp(`guard-record: not recorded: publication lock unreadable: ${lock.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}; delete it if no recorder is running; no attempt was recorded`));
  assert.match(fs.readFileSync(knownIssues, "utf8"), /\| guarded 2026-11-01 \|/);
  assert.equal(fs.existsSync(path.join(root, "demo.guards.md")), false);
  assert.ok(fs.existsSync(lock), "the lock is left for the operator to delete");
  assert.equal(fs.existsSync(entry), false, "the retry against the empty lock saves no attempt either");

  // once the operator deletes the lock, the next recheck publishes
  fs.rmSync(lock);
  const after = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 6000 });
  assert.equal(after.status, 2, after.stderr);
  assert.equal(fs.readdirSync(entry).length, 1, "the recheck after the manual removal records one attempt");
  assert.match(fs.readFileSync(knownIssues, "utf8"),
    /\| guard blocked \d{4}-\d{2}-\d{2} \(last pass 2026-11-01\) \|/, after.stderr);
  assert.match(fs.readFileSync(path.join(root, "demo.guards.md"), "utf8"),
    /^- Current result: blocked$/m);
});
