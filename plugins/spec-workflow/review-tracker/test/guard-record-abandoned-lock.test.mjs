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

test("P-12.3 a blocked recheck can publish after the previous recorder dies acquiring its lock", (t) => {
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

  const fastClock = preload(`
    const start = Date.now();
    let tick = 0;
    Date.now = () => start + 121000 * tick++;
  `);
  const retry = spawnSync(process.execPath, ["--import", fastClock, ...args], {
    encoding: "utf8", timeout: 6000,
  });
  assert.equal(retry.status, 2, retry.stderr);
  assert.match(fs.readFileSync(knownIssues, "utf8"),
    /\| guard blocked \d{4}-\d{2}-\d{2} \(last pass 2026-11-01\) \|/, retry.stderr);
  assert.match(fs.readFileSync(path.join(root, "demo.guards.md"), "utf8"),
    /^- Current result: blocked$/m);
});
