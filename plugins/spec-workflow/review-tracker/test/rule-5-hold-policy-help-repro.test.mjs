import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("hold-policy help tells operators that Rule 5 requires the reviewer's file list", () => {
  const cli = fileURLToPath(new URL("../bin/spec-settings.mjs", import.meta.url));
  const help = execFileSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
  const option = help.split("\n").find((line) => /^\s*set hold-policy /.test(line));
  assert.match(option, /\brule 5\b/i);
  assert.match(
    option,
    /\bDEFECT-FILES\b|\b(?:usable|valid|clear) (?:review(?:er's)? )?(?:file|path) list\b/i,
    "Rule 5 help must tell operators that test-only scope still requires the reviewer's file list",
  );
});
