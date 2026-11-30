import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const recorder = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);

test("a misplaced end marker cannot erase a neighboring entry's section", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".guard-overlapping-markers-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tracker = path.join(root, "tracker.json");
  const issues = path.join(root, "demo.known-issues.md");
  const guards = path.join(root, "demo.guards.md");
  const neighbor = [
    "<!-- guard:KI-2:begin -->", "## KI-2", "- Current result: pass",
    "<!-- guard:KI-2:end -->", "",
  ].join("\n");
  const before = [
    "# Guards: demo", "", "<!-- guard:KI-1:begin -->", "## KI-1",
    "- Current result: pass", "", neighbor, "<!-- guard:KI-1:end -->", "",
  ].join("\n");
  fs.writeFileSync(tracker, JSON.stringify({
    slug: "demo", status: "closed", outcome: "complete",
  }));
  fs.writeFileSync(issues, [
    "| KI-1 | plan | a | a | a | guarded 2026-11-01 |",
    "| KI-2 | plan | b | b | b | guarded 2026-11-02 |", "",
  ].join("\n"));
  fs.writeFileSync(guards, before);

  const run = spawnSync(process.execPath, [
    recorder, root, "demo", "KI-1", path.join(root, "missing-model"), tracker,
  ], { encoding: "utf8", timeout: 7000 });
  assert.ifError(run.error);
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /^guard-record: not recorded: guards\.md marker structure is broken at line \d+: .*; no attempt was recorded$/m);
  assert.equal(fs.existsSync(path.join(root, "demo.guards.evidence")), false, "the marker error at write-ahead saves no attempt");
  assert.match(fs.readFileSync(issues, "utf8"), /^\| KI-1 \|.*\| guard blocked /m, "the Status was demoted first");
  assert.equal(fs.readFileSync(guards, "utf8"), before,
    "an overlapping marker layout must leave the guards file untouched");
});
