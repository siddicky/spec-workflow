import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { visibleLines } from "../server/impl.mjs";

test("the after-replay procedure tells the operator how to refresh the build report", () => {
  const file = new URL("../../skills/spec-guard/SKILL.md", import.meta.url);
  const lines = visibleLines(fs.readFileSync(file, "utf8").split("\n"));
  const start = lines.indexOf("### After a replay");
  assert.notEqual(start, -1);
  const end = lines.findIndex((line, index) => index > start && /^## /.test(line));
  const recovery = lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
  assert.match(recovery, /\bguard-report\.mjs\b/,
    "A standalone replay does not refresh the saved build report");
});
