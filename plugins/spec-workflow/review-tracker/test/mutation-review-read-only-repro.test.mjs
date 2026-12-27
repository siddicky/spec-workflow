import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setupTestEnv } from "./helpers/env.mjs";
import { askCodex } from "../../skills/spec-guard/scripts/mutation-review.mjs";

test("a failed permission probe never starts a full-access reviewer", async (t) => {
  const env = setupTestEnv("rt-mutation-review-profile-");
  t.after(env.cleanup);
  const standIn = path.join(env.root, "codex");
  const calls = path.join(env.root, "exec.json");
  fs.writeFileSync(standIn, `#!${process.execPath}
const fs = require("node:fs");
const [command, ...args] = process.argv.slice(2);
if (command === "sandbox") process.exit(1);
if (command !== "exec") process.exit(2);
fs.writeFileSync(${JSON.stringify(calls)}, JSON.stringify(args));
`, { mode: 0o755 });

  const original = process.env.CODEX_BIN;
  t.after(() => {
    if (original === undefined) delete process.env.CODEX_BIN;
    else process.env.CODEX_BIN = original;
  });
  process.env.CODEX_BIN = standIn;

  await askCodex({ prompt: "Review the fixture.", model: "gpt-6.2-sol", repo: env.root });

  const args = fs.existsSync(calls) ? JSON.parse(fs.readFileSync(calls, "utf8")) : [];
  assert.equal(args.some((arg) => arg.includes("danger-full-access")), false, JSON.stringify(args));
});
