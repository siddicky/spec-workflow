import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

process.env.REVIEW_TRACKER_NO_STDIO = "1";
const { tools } = await import("../server/review-tracker.mjs");

const SKILL_PATH = new URL("../../skills/spec-ralph/SKILL.md", import.meta.url);
const FLAGS_LINE_RE = /^ *- \*\*Flags\.\*\*/;

const UNFLAGGED_DESC =
  "the second time on the same head the verdict is accepted and the flags are recorded as unanswered (listed in the report).";
const FLAGGED_DESC =
  "On a run with monotonic_gate: true, a FIXED verdict that leaves a flag unanswered the second time is recorded as PARTIAL (contradiction), whether or not the task has an agreed review rule.";

const EXPECTED_SKILL_PASSAGE =
  "the second miss accepts the verdict and records `unanswered_flags`. On a flagged run (`monotonic_gate: true`) a FIXED verdict on that second miss is recorded as PARTIAL.";

function visibleLines(text) {
  const out = [];
  let fence = null;
  let inComment = false;
  for (const line of text.split(/\r?\n/)) {
    if (fence) {
      const close = line.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
      continue;
    }
    if (!inComment) {
      const open = line.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
      if (open && (open[1][0] !== "`" || !open[2].includes("`"))) {
        fence = { ch: open[1][0], len: open[1].length };
        continue;
      }
    }
    let rest = line;
    let visible = "";
    while (rest.length > 0) {
      if (inComment) {
        const end = rest.indexOf("-->");
        if (end < 0) break;
        rest = rest.slice(end + 3);
        inComment = false;
      } else {
        const start = rest.indexOf("<!--");
        if (start < 0) {
          visible += rest;
          break;
        }
        visible += rest.slice(0, start);
        rest = rest.slice(start + 4);
        inComment = true;
      }
    }
    out.push(visible);
  }
  return out;
}

test("P-5.1 record_lane_attest description states the flagged-run second-miss demotion immediately after the unflagged rule", () => {
  const description = tools.record_lane_attest?.description;
  assert.equal(typeof description, "string");
  assert.ok(
    description.includes(`${UNFLAGGED_DESC} ${FLAGGED_DESC}`),
    "record_lane_attest description must place the flagged-run sentence immediately after the unflagged second-miss sentence",
  );
});

test("P-5.2 spec-ralph SKILL.md Flags bullet states the flagged-run second-miss demotion immediately after the unflagged rule", () => {
  const skillText = fs.readFileSync(SKILL_PATH, "utf8");
  const flagLines = visibleLines(skillText).filter((line) => FLAGS_LINE_RE.test(line));
  assert.equal(flagLines.length, 1, "SKILL.md must have exactly one visible Flags bullet line");
  assert.ok(
    flagLines[0].includes(EXPECTED_SKILL_PASSAGE),
    "the Flags bullet line must place the flagged-run sentence immediately after the unflagged second-miss sentence",
  );
});
