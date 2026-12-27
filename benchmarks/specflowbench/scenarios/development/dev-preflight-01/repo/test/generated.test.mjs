import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildTable, render } from "../scripts/build-rates.mjs";

test("the generated table is current", () => {
  const data = JSON.parse(fs.readFileSync(new URL("../data/rates.json", import.meta.url), "utf8"));
  const published = fs.readFileSync(new URL("../src/generated/rates.mjs", import.meta.url), "utf8");
  assert.equal(published, render(buildTable(data)));
});
