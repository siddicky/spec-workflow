// Tool argument validation (server/schema.mjs): every published tool schema compiles under Ajv strict mode, and
// tools/call over stdio refuses arguments that break the schema, with a message the caller can act on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compile, validateArgs } from "../server/schema.mjs";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "../server/review-tracker.mjs");
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-schema-"));
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
const { tools } = await import(SERVER);

test("every tool schema compiles in strict mode", () => {
  const names = Object.keys(tools);
  assert.ok(names.length > 40, `only ${names.length} tools`);
  for (const name of names) {
    assert.ok(tools[name].schema && typeof tools[name].schema === "object", `${name} has no schema`);
    assert.doesNotThrow(() => compile(tools[name].schema), name);
  }
});

test("validateArgs names the path and the problem", () => {
  const schema = { type: "object", properties: { run_id: { type: "string" }, n: { type: "integer" }, k: { enum: ["a", "b"] } }, required: ["run_id"] };
  assert.deepEqual(validateArgs(schema, { run_id: "r" }), []);
  assert.deepEqual(validateArgs(schema, { run_id: "r", extra: 1 }), [], "extra properties stay accepted");
  const p = validateArgs(schema, { n: "1", k: "c" });
  assert.ok(p.includes("run_id: required"), p.join("; "));
  assert.ok(p.some((s) => s.startsWith("n: must be integer")), p.join("; "));
  assert.ok(p.includes('k: must be one of "a", "b"'), p.join("; "));
});

function rpc(lines) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.REVIEW_TRACKER_NO_STDIO;
    const child = spawn(process.execPath, [SERVER], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      out += d;
      const got = out.split("\n").filter(Boolean);
      if (got.length >= lines.length) {
        child.kill();
        resolve(got.map((l) => JSON.parse(l)));
      }
    });
    child.on("error", reject);
    for (const l of lines) child.stdin.write(JSON.stringify(l) + "\n");
  });
}

test("tools/call refuses arguments that break the schema", async () => {
  const [badType, notObject, ok] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "gate_status", arguments: { run_id: 42 } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "gate_status", arguments: [] } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_runs", arguments: {} } },
  ]);
  assert.equal(badType.result.isError, true);
  assert.match(badType.result.content[0].text, /invalid arguments for gate_status:\n- run_id: must be string/);
  assert.equal(notObject.result.isError, true);
  assert.match(notObject.result.content[0].text, /arguments must be an object/);
  assert.notEqual(ok.result.isError, true, ok.result.content?.[0]?.text);
});
