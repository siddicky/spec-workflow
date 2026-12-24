import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("Marketplace release metadata agrees with the bundled tracker version", () => {
  const marketplace = JSON.parse(fs.readFileSync(".claude-plugin/marketplace.json", "utf8"));
  const entry = marketplace.plugins.find((plugin) => plugin.name === "spec-workflow");
  assert.equal(entry.version, "0.43.0");
  for (const [, advertised] of entry.description.matchAll(/\btracker\s+(\d+\.\d+\.\d+)\b/g)) {
    assert.equal(advertised, "1.43.0", "the marketplace description's tracker version");
  }
});
