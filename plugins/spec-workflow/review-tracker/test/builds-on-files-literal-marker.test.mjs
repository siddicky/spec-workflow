import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

test("an unquoted Files value that is not a no-files marker is reported as written", () => {
  const plan = [
    "## Steps",
    "",
    "1. Generate.",
    "   Depends on: none",
    "   Builds on: nothing (new)",
    "   Files: __none",
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 1 | `node --version` |",
  ].join("\n");

  // reported as a warning (see builds-on-unquoted-files.test.mjs): written as it is, never taken for the `none` marker
  const { warnings } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.ok(
    warnings.some((warning) => /^step 1:.*Files: __none/.test(warning)),
    JSON.stringify(warnings),
  );
});
