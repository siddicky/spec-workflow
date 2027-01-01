import { test } from "node:test";
import assert from "node:assert/strict";
import { replaceSection } from "../server/ship-record.mjs";

const title = "Pull request";
const lines = ["## Pull request", "", "Decision: no_pull_request"];
const replacement = lines.join("\n");

test("updating the decision respects Markdown headings and fences", async (t) => {
  const cases = [
    ["indented heading", "## Pull request", "  ## Guard notes\n\nKeep this.\n"],
    ["tab separator", "## Pull request", "##\tGuard notes\n\nKeep this.\n"],
    ["Setext heading", "## Pull request", "Guard notes\n-----------\n\nKeep this.\n"],
    ["closing hashes", "  ## Pull request ##", "## Guard notes\n\nKeep this.\n"],
  ];
  for (const [name, heading, suffix] of cases) {
    await t.test(name, () => {
      const prefix = "# Build report\n\n- run: i-demo\n\n";
      const before = `${prefix}${heading}\n\nPrevious decision.\n\n${suffix}`;
      assert.equal(replaceSection(before, title, lines), `${prefix}${replacement}\n\n${suffix}`);
    });
  }

  await t.test("an unclosed fence runs to the end of the section", () => {
    const before = "## Pull request\n\nPrevious decision.\n\n```md\n## Example heading\nOld example.\n";
    assert.equal(replaceSection(before, title, lines), `${replacement}\n`);
  });
});
