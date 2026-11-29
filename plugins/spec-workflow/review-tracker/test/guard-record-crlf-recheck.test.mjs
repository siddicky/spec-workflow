import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const recorder = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);

test("P-12.7 a blocked recheck replaces the old section in a CRLF guards file", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".guard-crlf-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tracker = path.join(root, "tracker.json");
  const knownIssues = path.join(root, "demo.known-issues.md");
  const guards = path.join(root, "demo.guards.md");
  const untouched = "# Guards: demo\r\n\r\n## KI-1\r\n- Result: failed\r\n\r\n";

  fs.writeFileSync(tracker, JSON.stringify({
    slug: "demo", status: "closed", outcome: "complete",
  }));
  fs.writeFileSync(knownIssues, "| KI-2 | plan | a | a | a | guarded 2026-11-01 |\n");
  fs.writeFileSync(guards, untouched + "<!-- guard:KI-2:begin -->\r\n## KI-2\r\n- Result: pass\r\n<!-- guard:KI-2:end -->\r\n\r\n");

  const run = spawnSync(process.execPath, [
    recorder, root, "demo", "KI-2", path.join(root, "missing-model"), tracker,
  ], { encoding: "utf8" });

  assert.equal(run.status, 2, run.stderr);
  assert.match(fs.readFileSync(knownIssues, "utf8"), /\| guard blocked \d{4}-\d{2}-\d{2} /);
  const published = fs.readFileSync(guards, "utf8");
  assert.ok(published.startsWith(untouched));
  assert.equal(published.split(/\r?\n/).filter((line) => line === "## KI-2").length, 1);
  assert.match(published, /^- Current result: blocked$/m);
  assert.doesNotMatch(published, /^- (?:Current result|Result): pass$/m);
});
