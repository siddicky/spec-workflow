import { test } from "node:test";
import assert from "node:assert/strict";
import { renderSection } from "../../skills/spec-guard/scripts/guard-record.mjs";

const first = {
  slug: "demo",
  attempt: "20261101T000000Z-001",
  date: "2026-11-01",
  outcome: "pass",
  repos: [
    { alias: "api", build_head: "api-base", head: "api-head" },
    { alias: "web", build_head: "web-base", head: "web-head" },
  ],
  model_digest: "model",
  configs: { "Normal.cfg": "normal" },
  checker: {
    mode: "local",
    jar_sha256: "jar",
    pinned: true,
    tla2tools: "1.7.4",
    runtime: "java",
  },
  property: { sha256: "property" },
};

test("P-8.3 changed revisions for each workspace member make the old pass stale", () => {
  const second = {
    ...first,
    attempt: "20261101T000000Z-002",
    repos: [
      { ...first.repos[0], alias: "web" },
      { ...first.repos[1], alias: "api" },
    ],
  };
  assert.match(renderSection("KI-1", [first, second]), /^  - 20261101T000000Z-001 pass stale$/m);
});

test("P-8.3 reordering unchanged workspace members preserves the binding", () => {
  const second = {
    ...first,
    attempt: "20261101T000000Z-002",
    repos: [...first.repos].reverse(),
  };
  assert.match(renderSection("KI-1", [first, second]), /^  - 20261101T000000Z-001 pass superseded$/m);
});
