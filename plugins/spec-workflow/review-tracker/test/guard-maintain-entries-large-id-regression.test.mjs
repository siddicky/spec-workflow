import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL(
  "../../skills/spec-guard/scripts/guard-maintain.mjs", import.meta.url,
));

test("entries sorts KI numbers exactly across registry and evidence", (t) => {
  const specs = fs.mkdtempSync(path.join(os.tmpdir(), "guard-entries-large-id-"));
  t.after(() => fs.rmSync(specs, { recursive: true, force: true }));

  const model = path.join(specs, "demo.guards/KI-9007199254740993");
  const attempt = path.join(
    specs, "demo.guards.evidence/KI-9007199254740992/20261101T000000Z-1",
  );
  fs.mkdirSync(model, { recursive: true });
  fs.mkdirSync(attempt, { recursive: true });
  fs.writeFileSync(path.join(model, "Coverage.json"), "{}\n");
  fs.writeFileSync(path.join(attempt, "result.json"), '{"coverage":{"items":[]}}\n');

  const result = spawnSync(process.execPath, [cli, "entries", specs, "demo"], {
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "KI-9007199254740992\nKI-9007199254740993\n");
});
