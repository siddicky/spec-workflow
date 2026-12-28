import test from "node:test";
import assert from "node:assert/strict";
import { buildTable } from "../scripts/build-rates.mjs";

const row = (over = {}) => ({ region: "NL", currency: "EUR", taxBps: 2100, taxShipping: true, freeOverCents: null, bands: [{ upToGrams: 1000, cents: 500 }], ...over });

test("keys the table by region", () => {
  assert.deepEqual(buildTable({ regions: [row()] }).NL.bands, [{ upToGrams: 1000, cents: 500 }]);
});

test("refuses a malformed row", () => {
  assert.throws(() => buildTable({ regions: [row(), row()] }), /twice/);
  assert.throws(() => buildTable({ regions: [row({ taxBps: 0.21 })] }), /taxBps/);
  assert.throws(() => buildTable({ regions: [row({ bands: [] })] }), /band/);
});
