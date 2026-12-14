import assert from "node:assert/strict";
import os from "node:os";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const runner = path.resolve(here, "../../skills/spec-guard/scripts/tlc-check.sh");
const checkout = path.join(here, "fixtures/tlc/checkout");

test("a setup exit preserves its diagnostic after a violation line", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "tlc-setup-diagnostic-"));
  try {
    const checker = path.join(scratch, "checker.sh");
    fs.writeFileSync(checker, `#!/bin/sh
printf '%s\\n' \\
  'Error: Invariant AtMostOneCharge is violated.' \\
  'Error: Parsing or semantic analysis failed.' \\
  'Encountered invalid token.' \\
  'Finished in 00s at (2026-11-25 04:44:09)'
exit 150
`, { mode: 0o755 });

    const result = spawnSync("sh", [runner, "P-3.1", checkout], {
      encoding: "utf8",
      env: { ...process.env, TLC_CMD: checker, TLC_EVIDENCE_DIR: "", TMPDIR: scratch },
    });

    assert.ifError(result.error);
    assert.equal(result.status, 2, result.stderr);
    assert.match(
      result.stdout,
      /^P-3\.1: NOT CHECKED \(normal config: Parsing or semantic analysis failed\. - Encountered invalid token\.\)$/m,
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
