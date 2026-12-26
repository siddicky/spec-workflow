import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import { PLUGIN_ROOT } from "./helpers/env.mjs";

const cli = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts", "guard-changes.mjs");
const root = "/__guard_changes_attestation_fixture__";
const evidence = root + "/demo.guards.evidence";
const entry = evidence + "/KI-1";
const attempts = [1, 2, 3].map((day) => "2026120" + day + "T000000Z-001");
const [first, middle, last] = attempts;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const description = sha("A charge stays within its limit.");

function record(limit) {
  const definition = "Limit == charges <= " + limit;
  const digest = sha(definition);
  return {
    schema_version: 1,
    outcome: "pass",
    checker: { pinned: true, mode: "local" },
    model: [{ path: "Rules.tla", sha256: sha(definition + "\n") }],
    property: {
      sha256: description,
      rules: [{
        name: "Limit",
        definition_sha256: digest,
        full_definition_sha256: digest,
        full_definition_covers: "rule",
      }],
    },
  };
}

function scan(records) {
  const dirs = { [root]: ["demo.guards.evidence"], [evidence]: ["KI-1"], [entry]: attempts };
  const files = Object.fromEntries(records.map((record, index) => [
    entry + "/" + attempts[index] + "/result.json",
    JSON.stringify(record),
  ]));
  const preload = `
    import fs from "node:fs";
    const dirs = ${JSON.stringify(dirs)};
    const files = ${JSON.stringify(files)};
    const { readdirSync, readFileSync } = fs;
    fs.readdirSync = (file, ...args) => dirs[file] ?? readdirSync(file, ...args);
    fs.readFileSync = (file, ...args) => files[file] ?? readFileSync(file, ...args);
  `;
  return spawnSync(
    process.execPath,
    ["--import", "data:text/javascript," + encodeURIComponent(preload), cli, root],
    { encoding: "utf8" },
  );
}

for (const [shape, damage] of [
  ["a null checker mode", (record) => { record.checker.mode = null; }],
  ["a null model", (record) => { record.model = null; }],
]) {
  test("P-11.2 reports and compares around a pinned pass with " + shape, () => {
    const damaged = record(3);
    const rules = damaged.property.rules.map((rule) => [rule.name, rule.full_definition_sha256]);
    damaged.property_approval = { token: sha(JSON.stringify({ property: description, rules })) };
    damage(damaged);

    const { status, stdout, stderr } = scan([record(1), damaged, record(3)]);
    assert.equal(stderr, "");
    assert.equal(status, 1, stdout);
    const lines = stdout.trimEnd().split("\n");
    assert.equal(lines.length, 2, stdout);
    assert.ok(lines.some((line) => line.startsWith("demo KI-1 " + middle + ": cannot be compared: ")), stdout);
    assert.ok(lines.includes("demo KI-1: " + first + " -> " + last + ": changed Limit"), stdout);
  });
}
