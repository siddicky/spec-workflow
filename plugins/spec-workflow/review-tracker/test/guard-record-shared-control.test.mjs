import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkRunner } from "../../skills/spec-guard/scripts/guard-record.mjs";

test("a single Broken.cfg run cannot supply evidence for two rules", (t) => {
  const pin = "P-1.1";
  const dir = path.resolve("virtual-evidence");
  const files = new Set(["normal", "witness", "broken"].flatMap((run) =>
    ["out", "rc"].map((extension) => path.join(dir, `${pin}.${run}.${extension}`)),
  ));
  t.mock.method(fs, "statSync", (file) => ({ isFile: () => files.has(file) }));
  const stdout = [
    `${pin}: negative control: First <- Broken.cfg (constant UseGuard)`,
    `${pin}: negative control: Second <- Broken.cfg (constant UseGuard)`,
    `${pin}: holds`,
  ].join("\n");
  const result = checkRunner({ stdout, status: 0, signal: null }, pin, dir, ["First", "Second"]);
  assert.equal(result.ok, false);
});
