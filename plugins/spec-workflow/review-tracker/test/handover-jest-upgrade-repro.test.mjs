import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the Jest upgrade note explains retirement before recording a finished iteration", () => {
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  const release = readme.split("\n## 0.46.1 ")[1].split("\n## ")[0];
  const retirement = release.split("\n").find((line) => line.includes("`disposition_repro`"));

  assert.match(retirement ?? "", /\b(?:finish\w*|complet\w*)\b/i);
  assert.match(retirement ?? "", /\b(?:unrecorded|not yet recorded|before recording|awaiting recording|`record_lane_iteration`)/i);
});
