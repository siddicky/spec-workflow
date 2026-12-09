import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { reproVerdict } from "../bin/lane-iter.mjs";

test("a wrapped dot reporter cannot verify a file exit after one passing test", (t) => {
  const carrier = fileURLToPath(new URL("../server/repro-evidence.mjs", import.meta.url));
  const fixture = 'import test from "node:test"; test("passes", () => {}); process.exitCode = 1;';
  const script = 'unset NODE_OPTIONS; exec "$1" --test --test-reporter=dot --import="$2" "$3"';
  const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";
  const cmd = ["sh", "-c", script, "wrapper", process.execPath,
    "data:text/javascript," + encodeURIComponent(fixture), carrier].map(quote).join(" ");
  const env = { ...process.env };
  for (const key of ["NODE_TEST_CONTEXT", "NODE_OPTIONS", "FORCE_COLOR", "NO_COLOR"]) delete env[key];
  const run = spawnSync("/bin/sh", ["-c", cmd], { env, encoding: "utf8" });
  const text = run.stdout + run.stderr;
  assert.equal(run.status, 1, text);
  assert.match(text, /^\.X$/m);
  assert.match(text, /'test failed'/);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => file === carrier ? text : read(file, ...args));
  assert.equal(reproVerdict({ exit: run.status, report: null }, carrier, process.cwd(), cmd).ok, false);
});
