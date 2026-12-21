import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const verifier = "plugins/spec-workflow/skills/spec-guard/scripts/conformance/verify-traces.mjs";
const normal = ".claude/specs/guard-integrity.conformance/KI-69/traces.normal.json";

test("the verifier delivers every uncovered-edge diagnostic to a slow reader", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trace-pipe-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const fixture = JSON.parse(fs.readFileSync(normal, "utf8"));
  fixture.traces = [];
  const files = Array.from({ length: 6 }, (_, index) => path.join(dir, `${index}.json`));
  for (const file of files) fs.writeFileSync(file, JSON.stringify(fixture));

  const child = spawn(process.execPath, [
    verifier, ...files.flatMap((file) => ["--fixture", file]),
  ], { stdio: ["ignore", "pipe", "pipe"] });
  const closed = once(child, "close");
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  child.stdout.pause();
  await delay(400);
  child.stdout.resume();

  const [status] = await closed;
  assert.equal(status, 1, stderr);
  const lines = stdout.split("\n").filter((line) => line.endsWith("is covered by no trace"));
  assert.equal(lines.length, files.length * fixture.edges.length);
  const reported = new Set(lines);
  for (const file of files) {
    for (const { from, to, action, params } of fixture.edges) {
      const args = [params.r, params.o].filter((param) => param !== undefined).join(", ");
      const diagnostic = `${file}: edge ${from} -${action}(${args})-> ${to} is covered by no trace`;
      assert.ok(reported.has(diagnostic), diagnostic);
    }
  }
});
