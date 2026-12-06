import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("AC-7 Review.md locates Code paths at the recording's bound revision", () => {
  const method = readFileSync(
    new URL("../../skills/spec-guard/property-checks.md", import.meta.url),
    "utf8",
  );
  const section = method.split(/^## Counterexample review\s*$/m)[1]
    ?.split(/^## /m)[0] ?? "";
  assert.doesNotMatch(
    section,
    /A `Code` path and line must exist at the commit the body's `\\\* bound:` line names/,
    "The model citation header does not select the revision used to validate Review.md",
  );
  assert.match(
    section,
    /\bbound (?:commit|head|revision)\b|\b(?:recording|recorder|attempt)\b[^\n]*\bbound\b/i,
    "The counterexample review instructions identify the recording's bound revision",
  );
});

test("AC-7 the review rules carry the recorder's revision and repo conditions", () => {
  const code = readFileSync(
    new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
    "utf8",
  );
  const method = readFileSync(
    new URL("../../skills/spec-guard/property-checks.md", import.meta.url),
    "utf8",
  );
  const section = method.split(/^## Counterexample review\s*$/m)[1]
    ?.split(/^## /m)[0] ?? "";
  // the recorder's own validation, quoted from guard-record.mjs: each Code cell is a repo-relative path:line
  // read with git cat-file blob at the attempt's bound head (revision.repos[].build_head) and checked against
  // that file's length there
  assert.match(
    code,
    /cat-file", "blob", `\$\{r\.build_head\}:\$\{file\}`/,
    "guard-record.mjs reads each Code path at the attempt's bound head",
  );
  assert.match(
    code,
    /is past the end of \$\{file\} at/,
    "guard-record.mjs bounds the Code line by the file's length at the bound head",
  );
  const fold = (s) => s.replace(/`/g, "").replace(/\s+/g, " ").trim();
  const flat = fold(section);
  assert.match(
    flat,
    /\bbound head\b/,
    "the counterexample review instructions locate Code paths at the attempt's bound head",
  );
  // the repo the Code column is read in is the recorder's own selection, carried word for word
  const selection = /^\/\/ The repo a replay \(and a review's Code column\) belongs to: (.+)$/m.exec(code)?.[1] ?? "";
  assert.ok(selection, "guard-record.mjs states which repo a review's Code column belongs to");
  assert.ok(
    flat.includes(fold(selection)),
    `the method quotes the recorder's repo selection: ${selection}`,
  );
});
