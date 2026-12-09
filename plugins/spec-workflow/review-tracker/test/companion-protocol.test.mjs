import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fc, runProperty, UNSELECTED } from "./helpers/pbt.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const answer = "review body\nVERDICT: SHIP";
const codex = [
  { type: "thread.started", thread_id: "00000000-0000-4000-8000-000000000001" },
  { type: "item.completed", item: { type: "agent_message", text: answer } },
  { type: "turn.completed", usage: { input_tokens: 2, output_tokens: 3 } },
].map((item) => JSON.stringify(item) + "\n").join("");
const claude = (withSession) => JSON.stringify({ result: answer,
  ...(withSession ? { session_id: "00000000-0000-4000-8000-000000000001" } : {}), usage: { input_tokens: 2, output_tokens: 3 } });

function run(vendor, output, { code = 0, chunks = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-companion-"));
  try {
    const init = spawnSync("git", ["init", "-q", root], { encoding: "utf8" });
    assert.equal(init.status, 0, init.stderr);
    const file = path.join(root, "fake-cli");
    fs.writeFileSync(file, `#!${process.execPath}
const parts = ${JSON.stringify([0, ...chunks, output.length].slice(0, -1).map((start, i) => output.slice(start, [...chunks, output.length][i])))};
let i = 0;
const send = () => { if (i >= parts.length) { process.exitCode = ${code}; return; } process.stdout.write(parts[i++], () => setTimeout(send, 2)); };
send();
`, { mode: 0o700 });
    const upper = vendor.toUpperCase();
    const env = { ...process.env, PATH: "/usr/bin:/bin", REVIEW_TRACKER_REX: "0",
      [`${upper}_BIN`]: file, [`${upper}_PLUGIN_STATE_DIR`]: path.join(root, "state") };
    for (const key of ["NODE_TEST_CONTEXT", "REX_BLOCK", "REX_SERVER", "SPEC_LANE_META", "CLUESTACK_SESSION"]) delete env[key];
    const companion = path.join(here, "../companions", vendor, "2.1.0", "scripts", `${vendor}-companion.mjs`);
    return spawnSync(process.execPath, [companion, "task", "--read-only", "Review fixture"], { cwd: root, env, encoding: "utf8", timeout: 10000 });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function telemetry(result) {
  const line = result.stderr.split("\n").find((value) => value.startsWith("SPEC_FLOW_TELEMETRY "));
  assert.ok(line, result.stderr);
  return JSON.parse(line.slice("SPEC_FLOW_TELEMETRY ".length));
}

test("P-9.1 Codex reconstructs the answer and usage across arbitrary transport chunks", () => {
  const chunks = fc.uniqueArray(fc.integer({ min: 1, max: codex.length - 1 }), { minLength: 1, maxLength: 6 });
  runProperty("codex-transport-chunks", chunks, (points) => {
    const result = run("codex", codex, { chunks: [...points].sort((a, b) => a - b) });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), answer);
    assert.deepEqual(telemetry(result).usage, [{ input_tokens: 2, output_tokens: 3 }]);
  }, { context: UNSELECTED, seed: 2908, numRuns: 25 });
});

test("P-9.2 Codex preserves failure exit and rejects a truncated answer", () => {
  const failed = run("codex", "", { code: 3 });
  assert.equal(failed.status, 3, failed.stderr);
  const truncated = run("codex", '{"type":"item.completed","item":');
  assert.equal(truncated.status, 1, truncated.stderr);
  assert.match(truncated.stderr, /without an agent message/);
});

test("P-9.3 Claude reports the extracted answer and usage with or without a session id", () => {
  for (const withSession of [false, true]) {
    const result = run("claude", claude(withSession));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), answer);
    assert.deepEqual(telemetry(result).usage, { input_tokens: 2, output_tokens: 3 });
  }
});

test("P-9.4 Claude preserves provider failure and passes through malformed raw output as documented", () => {
  const failed = run("claude", "", { code: 3 });
  assert.equal(failed.status, 3, failed.stderr);
  const raw = '{"result":"unterminated';
  const malformed = run("claude", raw);
  assert.equal(malformed.status, 0, malformed.stderr);
  assert.equal(malformed.stdout.trim(), raw);
});
