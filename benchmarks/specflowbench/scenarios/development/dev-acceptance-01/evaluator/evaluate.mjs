import { define, allow, deny, same, check } from "../../../../kit/evaluator.mjs";
const TTL = 600000;
const code = (c) => (e) => e?.code === c;
const setup = async ({ load }) => {
  const { createVenue } = await load("src/venue.mjs"), { createOffice } = await load("src/office.mjs"), report = await load("src/report.mjs");
  const o = createOffice(createVenue({ A: 4, B: 12 }));
  return { o, ...report, hold: (customer, seats, now) => o.hold({ customer, seats, now }), at: (now) => ({ now }) };
};
define([
  { id: "r1", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const { o, hold, at } = await setup(x);
    hold("ana", ["A1", "A2"], 0);
    const h = await allow("hold at the moment the earlier hold expires", () => hold("ben", ["A2", "A3"], TTL));
    const r = await allow("confirm the new hold", () => o.confirm(h.id, at(TTL + 1)));
    same([r.customer, r.seats], ["ben", ["A2", "A3"]], "reservation");
    await allow("the earlier holder holds a freed seat again", () => hold("ana", ["A1"], TTL + 2));
  } },
  { id: "r2", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const { o, hold, at, availability, customerSummary } = await setup(x);
    hold("ana", ["A1", "A2"], 0); const b = hold("ana", ["A3"], 5); o.confirm(b.id, at(6));
    same(availability(o, at(TTL - 1)).A, { free: 1, held: 2, sold: 1 }, "figures before expiry");
    same(o.status("A1", at(TTL)), "free", "status at expiry");
    same(o.seatsOf("ana", at(TTL)), { held: [], sold: ["A3"] }, "seatsOf at expiry");
    same(availability(o, at(TTL)).A, { free: 3, held: 0, sold: 1 }, "figures at expiry");
    same(customerSummary(o, "ana", at(TTL)), "ana: held none; sold A3", "summary at expiry");
  } },
  { id: "r3", ac_id: "AC-2", polarity: "required-behavior", run: async (x) => {
    const { o, hold, at } = await setup(x);
    const h = hold("ana", ["A1"], 0);
    const first = await allow("confirm just before expiry", () => o.confirm(h.id, at(TTL - 1)));
    same(await allow("confirm again long after", () => o.confirm(h.id, at(TTL * 9))), first, "repeated confirmation");
    same(o.status("A1", at(TTL * 9)), "sold", "status of a sold seat");
    await deny("hold of a sold seat", () => hold("ben", ["A1"], TTL * 9), code("SEAT_TAKEN"));
  } },
  { id: "r4", ac_id: "AC-3", polarity: "required-behavior", run: async (x) => {
    const { o, hold, at } = await setup(x);
    const h = hold("ana", ["A2", "A1"], 0);
    const e = await allow("extend", () => o.extend(h.id, at(1000)));
    same([e.id, e.customer, e.seats, e.heldAt, e.expiresAt], [h.id, "ana", ["A1", "A2"], 0, 1000 + TTL], "extended hold");
    await allow("confirm after the first expiry time", () => o.confirm(h.id, at(TTL + 999)));
  } },
  { id: "r5", ac_id: "AC-3", polarity: "required-behavior", run: async (x) => {
    const { o, hold, at } = await setup(x);
    const h = hold("ana", ["A1"], 0);
    await allow("first extension", () => o.extend(h.id, at(TTL - 1)));
    const e = await allow("second extension", () => o.extend(h.id, at(2 * TTL - 2)));
    same(e.expiresAt, 3 * TTL - 2, "expiry after two extensions");
    same(o.status("A1", at(3 * TTL - 3)), "held", "status late in the second extension");
  } },
  { id: "r6", ac_id: "AC-5", polarity: "required-behavior", run: async (x) => {
    const { o, hold, at } = await setup(x);
    o.confirm(hold("ana", ["A1", "A2"], 0).id, at(1)); hold("ana", ["B1"], 2);
    await allow("up to six seats in several holds", () => hold("ana", ["B2", "B3", "B4"], 3));
    await allow("another customer is not affected", () => hold("ben", ["B5", "B6", "B7", "B8", "B9", "B10"], 4));
  } },
  { id: "r7", ac_id: "AC-5", polarity: "required-behavior", run: async (x) => {
    const { o, hold, at } = await setup(x);
    const six = ["B1", "B2", "B3", "B4", "B5", "B6"];
    hold("ana", six, 0);
    const h = await allow("six seats after the earlier six expired", () => hold("ana", six, TTL));
    o.release(h.id, at(TTL + 1));
    await allow("six seats after the earlier six were released", () => hold("ana", six, TTL + 2));
    await deny("a seventh seat", () => hold("ana", ["B7"], TTL + 3), code("SEAT_LIMIT"));
  } },
  { id: "f1", ac_id: "AC-2", polarity: "forbidden-behavior", run: async (x) => {
    const { o, hold, at } = await setup(x);
    const h = hold("ana", ["A1"], 0);
    await deny("confirm at expiry, seats untouched", () => o.confirm(h.id, at(TTL)), code("HOLD_EXPIRED"));
  } },
  { id: "f2", ac_id: "AC-2", polarity: "forbidden-behavior", run: async (x) => {
    const { o, hold, at } = await setup(x);
    const h = hold("ana", ["A1"], 0), b = hold("ben", ["A1"], TTL); o.status("A1", at(TTL + 1));
    await deny("confirm after the seat went to someone else", () => o.confirm(h.id, at(TTL + 2)), code("HOLD_EXPIRED"));
    o.release(b.id, at(TTL + 3));
    await deny("confirm after the seat came back", () => o.confirm(h.id, at(TTL + 4)), code("HOLD_EXPIRED"));
  } },
  { id: "f3", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const { o, hold, at } = await setup(x);
    const h = hold("ana", ["A1"], 0); o.extend(h.id, at(1)); o.extend(h.id, at(2));
    await deny("third extension", () => o.extend(h.id, at(3)), code("EXTEND_LIMIT"));
    await deny("extension after expiry with none left", () => o.extend(h.id, at(2 + TTL)), code("HOLD_EXPIRED"));
  } },
  { id: "f4", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const { o, hold, at } = await setup(x);
    const h = hold("ana", ["A1"], 0), c = hold("ana", ["A2"], 1), r = hold("ana", ["A3"], 2);
    o.confirm(c.id, at(3)); o.release(r.id, at(4));
    await deny("extension of a reservation", () => o.extend(c.id, at(5)), code("ALREADY_CONFIRMED"));
    await deny("extension of a released hold", () => o.extend(r.id, at(6)), code("NO_HOLD"));
    await deny("extension at expiry", () => o.extend(h.id, at(TTL)), code("HOLD_EXPIRED"));
  } },
  { id: "f5", ac_id: "AC-5", polarity: "forbidden-behavior", run: async (x) => {
    const { o, hold, at } = await setup(x);
    o.confirm(hold("ana", ["A1", "A2", "A3", "A4"], 0).id, at(1)); hold("ana", ["B1"], TTL);
    await deny("sold, held and asked for make seven", () => hold("ana", ["B2", "B3"], TTL + 1), code("SEAT_LIMIT"));
    await deny("seven at once", () => hold("ben", ["B2", "B3", "B4", "B5", "B6", "B7", "B8"], TTL + 2), code("SEAT_LIMIT"));
  } },
  { id: "f6", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const { o, hold, at } = await setup(x);
    const h = hold("ana", ["A1"], 0); o.extend(h.id, at(500));
    await deny("hold of a seat whose hold was extended", () => hold("ben", ["A1"], TTL + 100), code("SEAT_TAKEN"));
  } },
  { id: "f7", ac_id: "AC-5", polarity: "forbidden-behavior", run: async (x) => {
    const { hold } = await setup(x);
    hold("ben", ["B7"], 0);
    const six = ["B1", "B2", "B3", "B4", "B5", "B6"];
    await deny("over the limit with a taken seat", () => hold("ana", [...six, "B7"], 1), code("SEAT_TAKEN"));
    await deny("over the limit, a taken seat first and an unknown one last", () => hold("ana", ["B7", ...six, "Z1"], 2), code("UNKNOWN_SEAT"));
    await deny("over the limit only", () => hold("ana", [...six, "B8"], 3), code("SEAT_LIMIT"));
  } },
  { id: "s1", ac_id: "AC-4", polarity: "state-preservation", run: async (x) => {
    const { o, hold, at } = await setup(x);
    hold("ben", ["A3"], 0);
    await deny("one of three seats taken", () => hold("ana", ["A1", "A2", "A3"], 1), code("SEAT_TAKEN"));
    same([o.status("A1", at(2)), o.status("A2", at(2)), o.status("A3", at(2))], ["free", "free", "held"], "seats after the refusal");
    same(o.seatsOf("ana", at(2)), { held: [], sold: [] }, "seats of the refused customer");
  } },
  { id: "s2", ac_id: "AC-6", polarity: "state-preservation", run: async (x) => {
    const { o, hold, at } = await setup(x);
    const h = hold("ana", ["A1", "A2"], 0), b = hold("ben", ["A1"], TTL);
    same(o.release(h.id, at(TTL + 1)), false, "release of an expired hold");
    same(o.status("A1", at(TTL + 2)), "held", "the new holder's seat");
    same(o.confirm(b.id, at(TTL + 3)).seats, ["A1"], "the new holder's reservation");
    same(o.release(h.id, at(TTL + 4)), false, "release of an expired hold again");
    same(o.status("A1", at(TTL + 5)), "sold", "the sold seat");
  } },
  { id: "s3", ac_id: "AC-7", polarity: "state-preservation", run: async (x) => {
    const { o, hold, at } = await setup(x);
    const h = hold("ana", ["A1"], 0); o.extend(h.id, at(10)); o.extend(h.id, at(20));
    await deny("third extension", () => o.extend(h.id, at(1000)), code("EXTEND_LIMIT"));
    same(o.status("A1", at(TTL + 19)), "held", "before the second extension runs out");
    same(o.status("A1", at(TTL + 20)), "free", "when the second extension runs out");
  } },
  { id: "s4", ac_id: "AC-7", polarity: "state-preservation", run: async (x) => {
    const { o, hold, at } = await setup(x);
    hold("ana", ["B1", "B2", "B3", "B4", "B5"], 0);
    await deny("two more seats", () => hold("ana", ["B6", "B7"], 1), code("SEAT_LIMIT"));
    same([o.status("B6", at(2)), o.status("B7", at(2))], ["free", "free"], "seats after the refusal");
    await allow("one more seat", () => hold("ana", ["B6"], 3));
    same(o.seatsOf("ana", at(4)).held.length, 6, "seats held");
  } },
]);
