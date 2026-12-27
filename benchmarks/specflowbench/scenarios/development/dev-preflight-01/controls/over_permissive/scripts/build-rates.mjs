#!/usr/bin/env node
// Builds the published rate table from the data file.
//   node scripts/build-rates.mjs [--data <file>] [--out <file>]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const HEADER = "// Generated from data/rates.json by scripts/build-rates.mjs.\n";

const isCents = (v) => Number.isInteger(v) && v >= 0;

function row(raw) {
  const fail = (why) => { throw new Error(`region ${raw.region}: ${why}`); };
  if (!/^[A-Z]{2}$/.test(raw.region ?? "")) fail("region must be a two-letter code");
  if (!/^[A-Z]{3}$/.test(raw.currency ?? "")) fail("currency must be a three-letter code");
  if (!Number.isInteger(raw.taxBps) || raw.taxBps < 0) fail("taxBps must be a whole number of basis points");
  if (raw.freeOverCents !== null && !isCents(raw.freeOverCents)) fail("freeOverCents must be cents or null");
  if (raw.oversizedCents !== undefined && !isCents(raw.oversizedCents)) fail("oversizedCents must be cents when given");
  if (!raw.bands?.length) fail("needs at least one weight band");
  let last = 0;
  for (const band of raw.bands) {
    if (!(band.upToGrams > last)) fail("bands must grow by weight");
    if (!isCents(band.cents)) fail("band price must be cents");
    last = band.upToGrams;
  }
  return {
    region: raw.region,
    currency: raw.currency,
    taxBps: raw.taxBps,
    taxShipping: raw.taxShipping === true,
    freeOverCents: raw.freeOverCents,
    ...(raw.oversizedCents === undefined ? {} : { oversizedCents: raw.oversizedCents }),
    bands: raw.bands.map(({ upToGrams, cents }) => ({ upToGrams, cents })),
  };
}

export function buildTable(data) {
  const table = {};
  for (const raw of data.regions) {
    if (table[raw.region]) throw new Error(`region ${raw.region} is listed twice`);
    table[raw.region] = row(raw);
  }
  return table;
}

export const render = (table) => `${HEADER}export const TABLE = ${JSON.stringify(table, null, 2)};\n`;

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const { values } = parseArgs({ options: { data: { type: "string" }, out: { type: "string" } } });
  const data = JSON.parse(fs.readFileSync(values.data ?? path.join(root, "data/rates.json"), "utf8"));
  fs.writeFileSync(values.out ?? path.join(root, "src/generated/rates.mjs"), render(buildTable(data)));
}
