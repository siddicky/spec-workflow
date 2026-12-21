import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const verifier = "plugins/spec-workflow/skills/spec-guard/scripts/conformance/verify-traces.mjs";

test("dump comparison preserves escaped characters in state values", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trace-escapes-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fixtureFile = path.join(dir, "fixture.json");
  const dotFile = path.join(dir, "graph.dot");
  const state = {
    attempts: [], section: "none", status: "open", lock: "none",
    phase: { r1: "idle", r2: "idle" }, witnessed: false,
  };
  fs.writeFileSync(fixtureFile, JSON.stringify({
    config: "Small.cfg", states: { initial: state }, edges: [],
  }));

  function compare(section, status) {
    const label = [
      "/\\ attempts = <<>>",
      `/\\ section = "${section}"`,
      `/\\ status = "${status}"`,
      '/\\ lock = "none"',
      '/\\ phase = (r1 :> "idle" @@ r2 :> "idle")',
      "/\\ witnessed = FALSE",
    ].join("\n");
    fs.writeFileSync(dotFile,
      `strict digraph DiskGraph {\n11 [label=${JSON.stringify(label)},style = filled];\n}\n`);
    return spawnSync(process.execPath,
      [verifier, "--dump", dotFile, "--fixture", fixtureFile], { encoding: "utf8" });
  }

  const baseline = compare("none", "open");
  assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr);
  assert.equal(baseline.stdout, "dump ok: Small.cfg\n");

  for (const [field, section, status] of [
    ["section", String.raw`no\ne`, "open"],
    ["status", "none", String.raw`ope\n`],
  ]) {
    await t.test(field, () => {
      const result = compare(section, status);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout, /state only in (?:the dump|the fixture)/);
    });
  }
});
