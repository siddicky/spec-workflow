import { test } from "node:test";
import assert from "node:assert/strict";
import { replaceSection } from "../server/ship-record.mjs";

test("a decision update preserves fenced Markdown before the Pull request section", async (t) => {
  for (const fence of ["```", "~~~"]) {
    await t.test(`preserve the excerpt fenced with ${fence}`, () => {
      const before = [
        "# Build report",
        "",
        "- run: i-demo",
        "",
        `${fence}markdown`,
        "## Pull request",
        "Example from the operator's note.",
        fence,
        "",
        "",
      ].join("\n");
      const after = "## Waves\n\nNo wave was merged.\n";
      const oldSection = "## Pull request\n\nDecision: none recorded.\n\n";
      const replacement = ["## Pull request", "", "Decision: no_pull_request"];
      const updated = replaceSection(before + oldSection + after, "Pull request", replacement);

      assert.ok(updated.startsWith(before), "preserve the excerpt and preceding report bytes");
      assert.ok(updated.endsWith(after), "preserve the following section");
      const section = updated.slice(before.length, -after.length);
      assert.match(section, /^## Pull request\n/);
      assert.match(section, /Decision: no_pull_request/);
      assert.doesNotMatch(section, /Decision: none recorded/);
    });
  }
});
