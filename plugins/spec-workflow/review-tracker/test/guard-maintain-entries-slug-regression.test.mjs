import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL(
  "../../skills/spec-guard/scripts/guard-maintain.mjs", import.meta.url,
));
const specs = fileURLToPath(new URL("../../../../.claude/specs/", import.meta.url));

test("entries returns a usage error for an invalid spec slug", () => {
  const result = spawnSync(process.execPath, [cli, "entries", specs, "bad slug"], {
    encoding: "utf8",
  });

  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, "");
});
