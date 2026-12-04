import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("AC-7 the operator summary includes the stale guard result", () => {
  const skill = readFileSync(
    new URL("../../skills/spec-guard/SKILL.md", import.meta.url),
    "utf8",
  );
  const visible = skill
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "");
  const afterResults = visible.split(/^## After the results\s*$/m)[1]
    ?.split(/^## /m)[0];
  const summary = afterResults?.split("\n")
    .find((line) => line.includes("Show the operator one line per entry"));
  assert.match(summary ?? "", /`stale`/);
});
