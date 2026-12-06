import assert from "node:assert/strict";
import test from "node:test";
import { REPRO_PROMPT, reproCitePrompt, reproFactLines } from "../server/impl.mjs";

// A reproduction whose command cannot run (exit 126 or 127) is dropped, and the reviewer's work with it. The next attester is
// told which command was rejected, and both prompt modes tell the reviewer where a runnable command comes from.
const contract = [{ id: "P-1.1", kind: "pin", texts: ["a pin"] }, { id: "AC-1", kind: "ac", texts: ["a criterion"] }];

test("the line for a rejected reproduction carries the command that was rejected", () => {
  const task = { repros: [{ id: "R-1", behaviour: "drops a row", status: "rejected", cmd: "npx jest tests/new.test.js", reject_reason: "its command could not be run (exit 127)" }] };
  const [line, ...rest] = reproFactLines(task, {});
  assert.equal(rest.length, 0);
  assert.match(line, /Reproduction R-1 \(drops a row\) was not kept: its command could not be run \(exit 127\)/);
  assert.match(line, /npx jest tests\/new\.test\.js/);
});

test("a long rejected command is clipped, a missing one is left out", () => {
  const long = `node --test ${"a/".repeat(300)}x.test.mjs`;
  const [clipped] = reproFactLines({ repros: [{ id: "R-1", behaviour: "b", status: "rejected", cmd: long, reject_reason: "why" }] }, {});
  assert.ok(clipped.length < 400, clipped.length);
  const [bare] = reproFactLines({ repros: [{ id: "R-2", behaviour: "b", status: "rejected", reject_reason: "why" }] }, {});
  assert.equal(bare, "- Reproduction R-2 (b) was not kept: why");
});

test("verified reproductions and notes are described as before", () => {
  const task = {
    repros: [{ id: "R-3", behaviour: "b", status: "verified", file: "t/a.test.mjs", by: "codex", reviewed_sha: "abcdef0123456789", last_run: { head_sha: "h", passed: true } }],
    repro_notes: [{ id: "N-1", behaviour: "n", why: "w" }],
  };
  const [v, n] = reproFactLines(task, { last_head_sha: "h" });
  assert.match(v, /Reproduction R-3 \(b\): `t\/a\.test\.mjs`, written by reviewer codex and verified to fail on abcdef0123; it passes at this head/);
  assert.match(n, /Note N-1 \(n\) is already filed for the operator/);
});

test("both prompt modes tell the reviewer to copy the runner invocation from the step's check commands", () => {
  for (const [mode, lines] of [["plain", REPRO_PROMPT], ["cite", reproCitePrompt(contract)]]) {
    const text = lines.join("\n");
    const cmd = lines.find((l) => l.startsWith("CMD:"));
    assert.match(cmd, /step's own check commands/, mode);
    assert.match(text, /exit 126 or 127/, mode);
    assert.doesNotMatch(text, /\bPATH\b/, mode);
  }
});
