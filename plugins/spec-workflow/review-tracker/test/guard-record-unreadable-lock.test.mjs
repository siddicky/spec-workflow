import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const recorder = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);

test("P-12.3 an unreadable lock records no attempt and leaves the Status; once deleted, the retry records and demotes", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".guard-unreadable-lock-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tracker = path.join(root, "tracker.json");
  const knownIssues = path.join(root, "demo.known-issues.md");
  const lock = path.join(root, "demo.guards.lock");
  const args = [recorder, root, "demo", "KI-1", path.join(root, "missing-model"), tracker];

  fs.writeFileSync(tracker, JSON.stringify({
    slug: "demo", status: "closed", outcome: "complete",
  }));
  fs.writeFileSync(knownIssues, "| KI-1 | plan | a | a | a | guarded 2026-11-01 |\n");
  fs.writeFileSync(lock, `${process.pid} ${Date.now()} test-holder\n`);

  const hook = `
    import fs from "node:fs";
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...args) => {
      if (file === ${JSON.stringify(lock)}) {
        throw Object.assign(new Error("cannot read lock"), { code: "EACCES" });
      }
      return read(file, ...args);
    };
    const start = Date.now();
    let tick = 0;
    Date.now = () => start + 121000 * tick++;
  `;
  const preload = `data:text/javascript;base64,${Buffer.from(hook).toString("base64")}`;
  const run = spawnSync(process.execPath, ["--import", preload, ...args], {
    encoding: "utf8", timeout: 3500,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 2, run.stderr);

  assert.match(run.stderr, /^guard-record: not recorded: publication lock unreadable: .*; no attempt was recorded$/m);
  const entry = path.join(root, "demo.guards.evidence", "KI-1");
  assert.equal(fs.existsSync(entry), false, "no attempt was saved");
  assert.equal(fs.readFileSync(knownIssues, "utf8"), "| KI-1 | plan | a | a | a | guarded 2026-11-01 |\n", "the Status stays guarded while the lock is there");
  assert.equal(fs.existsSync(path.join(root, "demo.guards.md")), false);

  fs.rmSync(lock, { force: true });
  const retry = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 3500 });
  assert.ifError(retry.error);
  assert.equal(retry.status, 2, retry.stderr);
  assert.equal(fs.readdirSync(entry).length, 1, "the retry records one attempt");
  assert.match(fs.readFileSync(knownIssues, "utf8"), /\| guard blocked .*last pass 2026-11-01/);
});
