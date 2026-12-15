import { test } from "node:test";
import assert from "node:assert/strict";
import { priorHistoryStatus, attesterSection, REPLAN_LIST_CAP } from "../server/orchestration.mjs";

const laneOf = (i, lanes) => lanes[(i - 1) % lanes.length];
function streakState(reviewCount, priorAnswersOfReview = () => [], extra = {}, lanes = ["L-1"]) {
  const byLane = new Map(lanes.map((id) => [id, { id, task_id: "T-1", history: [] }]));
  for (let k = 1; k <= reviewCount; k++) {
    const lane = byLane.get(laneOf(k, lanes));
    lane.history.push({ iter: k });
    lane.history.push({
      attest: "NOT-FIXED", reviewed_iter: k, snapshot: `sha${k}`, summary: `finding ${k}`,
      ts: `2026-12-01T00:00:${String(k).padStart(2, "0")}Z`,
      prior: priorAnswersOfReview(k).map(([j, verdict]) => ({ lane: laneOf(j, lanes), iter: j, verdict })),
    });
  }
  return { tasks: [{ id: "T-1", status: "in_progress" }], lanes: [...byLane.values()], ...extra };
}
const task = { id: "T-1", status: "in_progress" };
const id = (k, lanes = ["L-1"]) => `${laneOf(k, lanes)}#${k}`;
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test("P-8.1 9-review streak with finding #1 unanswered and #2-#8 FIXED is not all fixed", () => {
  const s = streakState(9, (k) => (k === 9 ? range(2, 8).map((j) => [j, "FIXED"]) : []));
  const h = priorHistoryStatus(s, task, null);
  assert.equal(h.earlier_count, 8);
  assert.equal(h.all_fixed, false);
  assert.deepEqual(h.standing, [id(1)]);
  assert.equal(h.earlier[0].status, "no_answer");
});

test("P-8.1 9-review streak with finding #1 STILL-BROKEN and #2-#8 FIXED is not all fixed", () => {
  const s = streakState(9, (k) => (k === 9 ? [[1, "STILL-BROKEN"], ...range(2, 8).map((j) => [j, "FIXED"])] : []));
  const h = priorHistoryStatus(s, task, null);
  assert.equal(h.earlier_count, 8);
  assert.equal(h.all_fixed, false);
  assert.deepEqual(h.standing, [id(1)]);
  assert.equal(h.earlier[0].status, "still_broken");
});

test("P-8.1 10-review streak with finding #1 STILL-BROKEN beyond the 8-finding window is standing", () => {
  const s = streakState(10, (k) => (k === 2 ? [[1, "STILL-BROKEN"]] : k === 10 ? range(2, 9).map((j) => [j, "FIXED"]) : []));
  const h = priorHistoryStatus(s, task, null);
  assert.equal(h.earlier_count, 9);
  assert.equal(h.all_fixed, false);
  assert.deepEqual(h.standing, [id(1)]);
  assert.equal(h.earlier[0].status, "still_broken");
});

test("P-8.1 9-review streak where all 8 earlier findings are FIXED is all fixed", () => {
  const s = streakState(9, (k) => (k === 9 ? range(1, 8).map((j) => [j, "FIXED"]) : []));
  const h = priorHistoryStatus(s, task, null);
  assert.equal(h.earlier_count, 8);
  assert.equal(h.all_fixed, true);
  assert.deepEqual(h.standing, []);
});

test("P-8.1 the latest PRIOR line wins over an earlier FIXED", () => {
  const s = streakState(4, (k) => (k === 2 ? [[1, "FIXED"]] : k === 4 ? [[1, "STILL-BROKEN"], [2, "FIXED"], [3, "FIXED"]] : []));
  const h = priorHistoryStatus(s, task, null);
  assert.equal(h.all_fixed, false);
  assert.deepEqual(h.standing, [id(1)]);
});

test("P-8.1 newest earlier finding unanswered while older ones are FIXED is not all fixed", () => {
  const s = streakState(5, (k) => (k === 4 ? range(1, 3).map((j) => [j, "FIXED"]) : []));
  const h = priorHistoryStatus(s, task, null);
  assert.equal(h.earlier_count, 4);
  assert.equal(h.all_fixed, false);
  assert.deepEqual(h.standing, [id(4)]);
});

test("P-8.1 a streak of one review has no earlier findings and is not all fixed", () => {
  const h = priorHistoryStatus(streakState(1), task, null);
  assert.equal(h.earlier_count, 0);
  assert.equal(h.all_fixed, false);
});

test("P-8.1 replan_after 0 still evaluates the full history across lanes", () => {
  const lanes = ["L-1", "L-2", "L-3"];
  const fixedAll = streakState(9, (k) => (k === 9 ? range(1, 8).map((j) => [j, "FIXED"]) : []), { replan_after: 0, monotonic_gate: true }, lanes);
  const h1 = priorHistoryStatus(fixedAll, task, null);
  assert.equal(h1.earlier_count, 8);
  assert.equal(h1.all_fixed, true);
  const oneOpen = streakState(9, (k) => (k === 9 ? range(1, 8).filter((j) => j !== 5).map((j) => [j, "FIXED"]) : []), { replan_after: 0, monotonic_gate: true }, lanes);
  const h2 = priorHistoryStatus(oneOpen, task, null);
  assert.equal(h2.all_fixed, false);
  assert.deepEqual(h2.standing, [id(5, lanes)]);
});

test("P-8.1 replan_after 0 emits PRIOR prompts on a monotonic_gate build", () => {
  const sec = attesterSection(streakState(3, () => [], { replan_after: 0, monotonic_gate: true }), task, null);
  assert.deepEqual(sec.ids, [id(1), id(2), id(3)]);
  assert.ok(sec.lines.length > 0);
  assert.equal(sec.lines[0], "## Earlier review findings on this task (answer each)");
  assert.ok(sec.lines.some((l) => l.includes("PRIOR <lane>#<iter>")));
});

test("P-8.1 replan_after 0 leaves an unflagged build without PRIOR prompts", () => {
  assert.deepEqual(attesterSection(streakState(3, () => [], { replan_after: 0 }), task, null), { lines: [], ids: [] });
  assert.deepEqual(attesterSection(streakState(3, () => [], { replan_after: 0, monotonic_gate: false }), task, null), { lines: [], ids: [] });
});

test("P-8.1 a monotonic_gate attester is still asked about a standing finding older than the last 8", () => {
  const s = streakState(10, (k) => (k === 10 ? range(2, 9).map((j) => [j, "FIXED"]) : []), { monotonic_gate: true });
  const sec = attesterSection(s, task, null);
  assert.deepEqual(sec.ids, [id(1), ...range(3, 10).map((k) => id(k))]);
  assert.ok(sec.lines.some((l) => l.startsWith(`- ${id(1)} `)));
});

test("P-8.1 an unflagged attester keeps the last-8 window", () => {
  const s = streakState(10, (k) => (k === 10 ? range(3, 9).map((j) => [j, "FIXED"]) : []));
  const sec = attesterSection(s, task, null);
  assert.equal(sec.ids.length, REPLAN_LIST_CAP);
  assert.deepEqual(sec.ids, range(3, 10).map((k) => id(k)));
});
