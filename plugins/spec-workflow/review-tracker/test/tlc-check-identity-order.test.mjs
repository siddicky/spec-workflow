import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const runner = path.resolve(here, "../../skills/spec-guard/scripts/tlc-check.sh");
const fixtures = path.join(here, "fixtures/tlc");

test("P-4.2 checker identity precedes every pin line when the first model is invalid", () => {
  const result = spawnSync(
    "sh",
    [runner, "P-3.1", fixtures, "P-3.2", path.join(fixtures, "checkout")],
    {
      encoding: "utf8",
      env: { ...process.env, TLC_CMD: "/nonexistent/tlc", TLC_EVIDENCE_DIR: "" },
    },
  );

  assert.ifError(result.error);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stdout, /^P-3\.1: NOT CHECKED /m);
  assert.match(result.stdout, /^P-3\.2: model in /m);

  const lines = result.stdout.split("\n");
  const firstPin = lines.findIndex((line) => /^P-\d+\.\d+:/.test(line));
  const checkerLines = lines.filter((line) => line.startsWith("tlc-check: checker "));
  assert.deepEqual(checkerLines, [
    "tlc-check: checker mode custom",
    "tlc-check: checker jar sha256 none pinned no tla2tools unknown",
    "tlc-check: checker runtime custom",
  ]);
  assert.deepEqual(lines.slice(firstPin - 3, firstPin), checkerLines, result.stdout);
});
