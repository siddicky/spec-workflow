import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const recorder = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);

test("a transient guards read error at write-ahead records no attempt; the next recheck records one blocked attempt and publishes", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".guard-read-recovery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tracker = path.join(root, "tracker.json");
  const issues = path.join(root, "demo.known-issues.md");
  const guards = path.join(root, "demo.guards.md");
  fs.writeFileSync(tracker, JSON.stringify({
    slug: "demo", status: "closed", outcome: "complete",
  }));
  fs.writeFileSync(issues, "| KI-1 | plan | trigger | signal | fix | guarded 2026-11-01 |\n");
  fs.writeFileSync(guards, [
    "<!-- guard:KI-1:begin -->", "## KI-1", "- Current result: pass",
    "<!-- guard:KI-1:end -->", "",
  ].join("\n"));

  const hook = `
    import fs from "node:fs";
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...args) => {
      if (file === ${JSON.stringify(guards)}) {
        throw Object.assign(new Error("injected guards read error"), { code: "EACCES" });
      }
      return read(file, ...args);
    };
  `;
  const preload = `data:text/javascript;base64,${Buffer.from(hook).toString("base64")}`;
  const args = [recorder, root, "demo", "KI-1", path.join(root, "missing-model"), tracker];
  const record = (options = []) => spawnSync(process.execPath, [...options, ...args], {
    encoding: "utf8", timeout: 7000,
  });
  const first = record(["--import", preload]);
  assert.ifError(first.error);
  assert.equal(first.status, 2, first.stderr);
  assert.match(first.stderr, /^guard-record: not recorded: guards\.md cannot be read: injected guards read error; no attempt was recorded$/m);
  const evidence = path.join(root, "demo.guards.evidence", "KI-1");
  assert.equal(fs.existsSync(evidence), false, "no attempt exists before the retry");

  const retry = record();
  assert.ifError(retry.error);
  assert.equal(retry.status, 2, retry.stderr);
  assert.match(fs.readFileSync(issues, "utf8"), /\| guard blocked /, retry.stderr);
  assert.match(fs.readFileSync(guards, "utf8"), /^- Current result: blocked$/m);

  const results = fs.readdirSync(evidence).map((attempt) =>
    JSON.parse(fs.readFileSync(path.join(evidence, attempt, "result.json"), "utf8")));
  assert.deepEqual(results.map((result) => result.outcome), ["blocked"]);
});
