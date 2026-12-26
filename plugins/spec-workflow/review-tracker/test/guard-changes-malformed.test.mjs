import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import { PLUGIN_ROOT } from "./helpers/env.mjs";

const cli = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts", "guard-changes.mjs");
const root = "/__guard_changes_fixture__";
const entry = root + "/demo.guards.evidence/KI-1";
const [first, middle, last] = [1, 2, 3].map((day) => "2026120" + day + "T000000Z-001");
const sha = (text) => createHash("sha256").update(text).digest("hex");

function record(limit) {
  const definition = "Limit == charges <= " + limit;
  const digest = sha(definition);
  const description = sha("At most one charge.");
  return {
    outcome: "pass",
    checker: { pinned: true, mode: "local" },
    model: [{ path: "Rules.tla", sha256: sha(definition + "\n") }],
    property: { sha256: description, rules: [{ name: "Limit", definition_sha256: digest }] },
    property_approval: { token: sha(JSON.stringify({ property: description, rules: [["Limit", digest]] })) },
  };
}

function scan(damaged) {
  const unapproved = record(2);
  delete unapproved.property_approval;
  const folders = {
    [root]: ["demo.guards.evidence"],
    [root + "/demo.guards.evidence"]: ["KI-1"],
    [entry]: [first, middle, last],
  };
  const files = Object.fromEntries(
    [[first, record(1)], [middle, damaged], [last, unapproved]].map(
      ([id, result]) => [entry + "/" + id + "/result.json", JSON.stringify(result)],
    ),
  );
  const source = [
    'import fs from "node:fs";',
    "const folders = " + JSON.stringify(folders) + ";",
    "const files = " + JSON.stringify(files) + ";",
    "const readdir = fs.readdirSync;",
    "const readFile = fs.readFileSync;",
    "fs.readdirSync = (path, ...args) => folders[path] ?? readdir(path, ...args);",
    "fs.readFileSync = (path, ...args) => files[path] ?? readFile(path, ...args);",
  ].join("\n");
  return spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(source), cli, root], {
    encoding: "utf8",
  });
}

const cases = {
  "invalid rule digest": (r) => { r.property.rules[0].definition_sha256 = "not-a-sha256"; },
  "invalid full rule digest": (r) => { r.property.rules[0].full_definition_sha256 = "not-a-sha256"; },
  "file coverage with a digest that disagrees with Rules.tla": (r) => {
    r.property.rules[0].full_definition_covers = "file";
    r.property.rules[0].full_definition_sha256 = sha("different file");
  },
  "invalid description digest": (r) => { r.property.sha256 = "not-a-sha256"; },
  "invalid Rules.tla digest": (r) => { r.model[0].sha256 = "not-a-sha256"; },
  "malformed checker mode": (r) => { r.checker.mode = { name: "local" }; },
  "malformed property on a blocked attempt": (r) => { r.outcome = "blocked"; r.property.rules = {}; },
  "malformed property on a stale attempt": (r) => { r.outcome = "stale"; r.property.rules = {}; },
};

for (const [shape, damage] of Object.entries(cases)) {
  test("P-11.2 reports and compares around " + shape, () => {
    const damaged = record(2);
    damage(damaged);
    const { status, stdout, stderr } = scan(damaged);
    assert.equal(stderr, "");
    assert.equal(status, 1, stdout);
    const lines = stdout.trim().split("\n");
    assert.equal(lines.length, 2, stdout);
    assert.ok(lines.some((line) => line.startsWith("demo KI-1 " + middle + ": cannot be compared: ")), stdout);
    assert.ok(lines.includes("demo KI-1: " + first + " -> " + last + ": changed Limit"), stdout);
  });
}
