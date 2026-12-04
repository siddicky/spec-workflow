import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("every documented new-build invocation requires the current proof-capable tracker", () => {
  const skill = readFileSync(
    new URL("../../skills/spec-ralph/SKILL.md", import.meta.url),
    "utf8",
  );
  const floors = Array.from(
    skill.matchAll(/min_server_version:\s*"([^"]+)"/g),
    ([, version]) => version,
  );
  assert.ok(floors.length > 0, "the skill documents a version floor");
  assert.deepEqual([...new Set(floors)], ["1.29.0"]);
});
