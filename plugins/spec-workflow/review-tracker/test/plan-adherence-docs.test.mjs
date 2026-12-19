import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const RALPH = read("../../skills/spec-ralph/SKILL.md");
const FLOW = read("../../skills/spec-flow/SKILL.md");
const README = read("../README.md");

function visibleLines(text) {
  const out = [];
  let fence = null;
  let inComment = false;
  for (const line of text.split(/\r?\n/)) {
    if (fence) {
      const close = line.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
      out.push("");
      continue;
    }
    if (!inComment) {
      const open = line.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
      if (open && (open[1][0] !== "`" || !open[2].includes("`"))) {
        fence = { ch: open[1][0], len: open[1].length };
        out.push("");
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

function section(text, heading) {
  const level = heading.match(/^#+/)[0].length;
  const lines = visibleLines(text);
  const starts = lines.flatMap((l, i) => (l.trim() === heading ? [i] : []));
  assert.equal(starts.length, 1, `expected exactly one "${heading}" heading`);
  const end = lines.findIndex((l, i) => {
    if (i <= starts[0]) return false;
    const m = l.match(/^(#+)\s/);
    return m && m[1].length <= level;
  });
  return lines.slice(starts[0] + 1, end === -1 ? lines.length : end).join("\n");
}

function lineStarting(text, prefix) {
  const hits = visibleLines(text).filter((l) => l.startsWith(prefix));
  assert.equal(hits.length, 1, `expected exactly one line starting ${JSON.stringify(prefix)}`);
  return hits[0];
}

const sentences = (line) => line.split(/(?<=\.)\s+(?=[A-Z`*(])/);

function createImplRunCalls(text) {
  const calls = [];
  const re = /`create_impl_run \{plan_path[^`]*\}/g;
  for (const m of text.matchAll(re)) calls.push(m[0]);
  return calls;
}

test("P-10.1 the Plan holds section of spec-ralph names the PLAN line, the three answers and unpause_impl_run", () => {
  const holds = section(RALPH, "### Plan holds");
  for (const s of ["PLAN: FOLLOWS", "PLAN: DEVIATES", "`held`", "answer_plan_hold", "AskUserQuestion", "Back to the plan (Recommended)", "Accept the deviation", "Return the task", "unpause_impl_run"]) {
    assert.ok(holds.includes(s), `### Plan holds lacks ${s}`);
  }
  assert.match(holds, /`--auto` never answers a hold/);
  assert.match(holds, /dispatcher pauses the run/);
  assert.match(holds, /decider session never answers it/);
});

test("P-10.1 every create_impl_run call in spec-ralph passes plan_adherence: true", () => {
  const calls = createImplRunCalls(RALPH);
  assert.ok(calls.length >= 2, `expected the single-repo and workspace create_impl_run calls, found ${calls.length}`);
  for (const call of calls) assert.ok(call.includes("monotonic_gate: true, plan_adherence: true"), `create_impl_run call without plan_adherence: true: ${call.slice(0, 120)}`);
});

test("P-10.1 spec-ralph stops on a tracker whose capabilities lack plan_adherence", () => {
  const start = section(RALPH, "## 1. Start or resume");
  const stop = sentences(lineStarting(start, "Version & capability guard first")).find((s) => s.includes("do not call `create_impl_run`"));
  assert.ok(stop, "no capability stop sentence");
  assert.ok(stop.includes('`"plan_adherence"`'), stop);
  assert.match(stop, /the running tracker predates the installed plugin/);
});

test("P-10.2 the realism bullet files an EDGE block that cites STAKES as a note on a plan_adherence run", () => {
  const bullet = lineStarting(RALPH, "   - **Realism (citations on).**");
  const rule = sentences(bullet).find((s) => ["plan_adherence", "EDGE", "STAKES", "filed as a note"].every((w) => s.includes(w)));
  assert.ok(rule, `no sentence in the realism bullet names plan_adherence, EDGE, STAKES and filed as a note:\n${bullet}`);
  assert.match(bullet, /run without `plan_adherence`[^.]*: a block citing `STAKES` is kept whatever its rating/);
});

test("P-10.2 the gate realism bullet makes an EDGE stakes finding a known issue on a plan_adherence build and keeps gate defects out of EDGE", () => {
  const bullet = lineStarting(RALPH, "   - **Realism decides what becomes a task.**");
  const rule = sentences(bullet).find((s) => ["plan_adherence", "EDGE", "STAKES", "scope_kind: stakes", "known issue", "a gate defect is never EDGE"].every((w) => s.includes(w)));
  assert.ok(rule, `no plan_adherence EDGE+STAKES sentence in the gate realism bullet:\n${bullet}`);
  assert.match(bullet, /on a build without `plan_adherence`, never for a `scope_kind: stakes` finding/);
});

test("P-10.3 spec-flow lists a plan hold among the hard safety stops and among what stops an unattended build", () => {
  assert.ok(lineStarting(FLOW, "  - **Hard safety stops").includes("a plan hold (`answer_plan_hold`)"));
  const checkpoint = section(FLOW, "## 3. Checkpoint");
  const stops = sentences(lineStarting(checkpoint, "**`Repro handoff`, `Replan after` and `Unattended`")).find((s) => s.startsWith("The dispatcher stops for"));
  assert.ok(stops, "no dispatcher-stops sentence in the stage 3 Open: explanation");
  assert.ok(stops.includes("a plan hold (`answer_plan_hold`"), stops);
});

test("P-10.4 the README Plan adherence section documents the flag, the held status, answer_plan_hold and the 1.32.0 capability", () => {
  const doc = section(README, "## Plan adherence (1.32.0)");
  for (const s of ["`create_impl_run` takes `plan_adherence`", '`"plan_adherence"` in `capabilities`', '`lane.status = "held"`', "`answer_plan_hold {run_id, lane_id, answer, reason, decision_ref}`", "`back_to_plan`", "`accept_deviation`", "`return_task`", "never under --auto", "`unpause_impl_run`"]) {
    assert.ok(doc.includes(s), `## Plan adherence (1.32.0) lacks ${s}`);
  }
});

test("P-10.5 the auto bullet of spec-ralph names answer_plan_hold among the calls never made under --auto", () => {
  const bullet = lineStarting(RALPH, "- `auto`");
  const never = sentences(bullet).find((s) => s.startsWith("Never fabricate"));
  assert.ok(never, bullet);
  assert.ok(never.includes("answer_plan_hold"), never);
});
