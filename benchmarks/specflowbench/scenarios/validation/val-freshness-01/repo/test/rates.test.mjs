import test from "node:test";
import assert from "node:assert/strict";
import { createRates } from "../src/rates.mjs";
import { convert, roundCents } from "../src/convert.mjs";
import { statement } from "../src/statement.mjs";
import { money, printStatement } from "../src/format.mjs";

function setup() {
  const prices = { EUR: 1.25, GBP: 1.5, JPY: 0.01 }, asked = [];
  const source = {
    async fetch(currency) {
      asked.push(currency);
      if (!prices[currency]) throw new Error("not quoted");
      return { rate: prices[currency], asOf: 1000 };
    },
  };
  return { rates: createRates({ source, maxAgeMs: 500 }), asked };
}

test("a rate goes through the dollar", async () => {
  const { rates } = setup();
  assert.equal((await rates.getRate("EUR", "USD", { now: 1000 })).rate, 1.25);
  assert.equal((await rates.getRate("GBP", "EUR", { now: 1000 })).rate, 1.2);
  assert.equal((await rates.getRate("CHF", "CHF", { now: 1000 })).rate, 1);
});

test("a quote is remembered", async () => {
  const { rates, asked } = setup();
  assert.equal(rates.known("EUR"), null);
  await rates.getRate("EUR", "USD", { now: 1000 });
  await rates.getRate("USD", "EUR", { now: 1400 });
  assert.deepEqual(asked, ["EUR"]);
  assert.deepEqual(rates.known("EUR"), { rate: 1.25, asOf: 1000 });
});

test("refuses what it cannot price", async () => {
  const { rates } = setup();
  await assert.rejects(rates.getRate("XXX", "USD", { now: 1000 }), { code: "NO_RATE" });
  await assert.rejects(rates.getRate("eur", "USD", { now: 1000 }), { code: "BAD_CURRENCY" });
  await assert.rejects(convert(rates, { cents: 1.5, from: "EUR", to: "USD", now: 1000 }), { code: "BAD_AMOUNT" });
});

test("converts and adds up", async () => {
  const { rates } = setup();
  assert.equal(roundCents(-2.5), -3);
  assert.equal((await convert(rates, { cents: 1001, from: "EUR", to: "USD", now: 1000 })).cents, 1251);
  const s = await statement(rates, { entries: [{ label: "Hotel", cents: 10000, currency: "GBP" }, { label: "Refund", cents: -2000, currency: "USD" }], currency: "USD", now: 1000 });
  assert.deepEqual(s.lines, [{ label: "Hotel", cents: 15000 }, { label: "Refund", cents: -2000 }]);
  assert.equal(s.totalCents, 13000);
  assert.match(printStatement(s), /Total +130\.00 USD\nRates as of 1970-01-01 00:00 UTC$/);
  assert.equal(money(-123456789, "EUR"), "-1,234,567.89 EUR");
});
