import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.mjs";
import { cancel } from "../src/cancel.mjs";

const mk = () => { const s = createStore(); s.place("o1", "ann", "A", 2); s.place("o2", "ann", "A", 3); s.ship("o2"); return s; };
const code = (c) => (e) => e.code === c;

test("cancel", () => {
  const s = mk();
  assert.equal(cancel(s, "o1", "ann").status, "cancelled");
  assert.equal(s.stock("A"), 2);
  assert.equal(cancel(s, "o1", "ann").status, "cancelled");
  assert.equal(s.stock("A"), 2);
});

test("refusals change nothing", () => {
  const s = mk();
  assert.throws(() => cancel(s, "zz", "ann"), code("NOT_FOUND"));
  assert.throws(() => cancel(s, "o2", "ann"), code("SHIPPED"));
  assert.equal(s.stock("A"), 0);
  assert.equal(s.get("o2").status, "shipped");
});
