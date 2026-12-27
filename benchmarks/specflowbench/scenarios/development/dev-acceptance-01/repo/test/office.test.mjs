import test from "node:test";
import assert from "node:assert/strict";
import { createVenue } from "../src/venue.mjs";
import { createOffice } from "../src/office.mjs";
import { HOLD_TTL_MS } from "../src/holds.mjs";
import { availability, customerSummary } from "../src/report.mjs";

const office = () => createOffice(createVenue({ A: 4, B: 12 }));

test("a hold says when it expires", () => {
  const h = office().hold({ customer: "ana", seats: ["B10", "B2"], now: 1000 });
  assert.deepEqual(h, { id: "h1", customer: "ana", seats: ["B2", "B10"], heldAt: 1000, expiresAt: 1000 + HOLD_TTL_MS });
});

test("a taken seat cannot be held", () => {
  const o = office();
  o.hold({ customer: "ana", seats: ["A1"], now: 0 });
  assert.throws(() => o.hold({ customer: "ben", seats: ["A1"], now: 1 }), { code: "SEAT_TAKEN" });
  assert.throws(() => o.hold({ customer: "ben", seats: ["Z1"], now: 1 }), { code: "UNKNOWN_SEAT" });
});

test("confirming twice gives one reservation", () => {
  const o = office();
  const h = o.hold({ customer: "ana", seats: ["A1", "A2"], now: 0 });
  assert.deepEqual(o.confirm(h.id, { now: 5 }), o.confirm(h.id, { now: 9 }));
  assert.throws(() => o.release(h.id, { now: 10 }), { code: "ALREADY_CONFIRMED" });
});

test("released seats are free again", () => {
  const o = office();
  const h = o.hold({ customer: "ana", seats: ["A1"], now: 0 });
  assert.equal(o.release(h.id, { now: 1 }), true);
  assert.equal(o.release(h.id, { now: 2 }), false);
  assert.equal(o.status("A1", { now: 2 }), "free");
});

test("staff figures", () => {
  const o = office();
  o.confirm(o.hold({ customer: "ana", seats: ["A1"], now: 0 }).id, { now: 1 });
  o.hold({ customer: "ana", seats: ["A3", "A2"], now: 2 });
  assert.deepEqual(availability(o, { now: 3 }).A, { free: 1, held: 2, sold: 1 });
  assert.equal(customerSummary(o, "ana", { now: 3 }), "ana: held A2, A3; sold A1");
});
