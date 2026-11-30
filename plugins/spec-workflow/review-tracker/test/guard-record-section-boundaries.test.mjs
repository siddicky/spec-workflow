import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const record = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);

test("P-12.3 a heading inside a blocked reason cannot intercept another entry's recheck", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".guard-record-boundary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tracker = path.join(root, "tracker.json");
  const guards = path.join(root, "demo.guards.md");
  const knownIssues = path.join(root, "demo.known-issues.md");

  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement", slug: "demo", status: "closed", outcome: "complete",
  }));
  fs.writeFileSync(knownIssues, [
    "| KI | From | Trigger | Signal | Fix | Status |",
    "|---|---|---|---|---|---|",
    "| KI-1 | plan | a | a | a | open |",
    "| KI-2 | plan | b | b | b | guarded 2026-11-01 |",
    "",
  ].join("\n"));

  function blocked(id, missingModel) {
    const result = spawnSync(process.execPath, [
      record, root, "demo", id, missingModel, tracker,
    ], { encoding: "utf8" });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /blocked: model directory/);
  }

  blocked("KI-1", path.join(root, "missing\n## KI-2\nmodel"));
  const firstSection = fs.readFileSync(guards, "utf8");
  fs.appendFileSync(guards, "<!-- guard:KI-2:begin -->\n## KI-2\n- Current result: pass\n<!-- guard:KI-2:end -->\n\n");

  blocked("KI-2", path.join(root, "other-missing-model"));
  const after = fs.readFileSync(guards, "utf8");
  assert.ok(after.startsWith(firstSection), "KI-1's published bytes must survive unchanged");
  assert.match(after.slice(firstSection.length), /^- Current result: blocked$/m);
  assert.doesNotMatch(after, /^- Current result: pass$/m);
});
