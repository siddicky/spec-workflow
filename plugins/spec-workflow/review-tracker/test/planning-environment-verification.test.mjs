import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parsePlan } from "../server/impl.mjs";

test("P-8.2 the export example does not schedule Environment annotations as shell commands", () => {
  const root = new URL("../../../../", import.meta.url);
  const docs = fs.readFileSync(new URL("docs/plan-format.md", root), "utf8");
  const exportPlan = [...docs.matchAll(/^```markdown\n([\s\S]*?)^```$/gm)]
    .map((match) => match[1])
    .find((block) => block.startsWith("# Export as JSON\n") && block.includes("\n## Steps\n"));
  assert.ok(exportPlan, "the guide contains the export plan");

  const { verificationObligations } = parsePlan(exportPlan, process.env.PATH, fileURLToPath(root));
  const annotationCommands = new Set(["STORE_URL", "STORE_TOKEN", "export --json"]);
  const scheduledAnnotations = verificationObligations.map(({ cmd }) => cmd)
    .filter((cmd) => annotationCommands.has(cmd));
  assert.deepEqual(scheduledAnnotations, []);
});
