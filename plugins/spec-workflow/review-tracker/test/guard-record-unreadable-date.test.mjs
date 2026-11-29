import assert from "node:assert/strict";
import { test } from "node:test";

const { nextStatus } = await import(process.cwd() + "/plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs");

test("P-12.10 republishing the same unreadable latest attempt yields the same Status on another day", (t) => {
  const history = [{
    attempt: "20261102T000000Z-001",
    outcome: "blocked",
    reason: "attempt record unreadable",
    date: null,
    unreadable: true,
  }];
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 3, 12) });
  const first = nextStatus("guarded 2026-11-01", history, "demo-ki-1");
  t.mock.timers.setTime(new Date(2026, 10, 4, 12).getTime());
  const second = nextStatus("guarded 2026-11-01", history, "demo-ki-1");
  assert.match(first, /^guard blocked .* \(last pass 2026-11-01\)$/);
  assert.equal(second, first);
});
