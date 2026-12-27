import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import { PLUGIN_ROOT } from "./helpers/env.mjs";

const cli = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts", "guard-changes.mjs");
const root = "/__guard_changes_record_shape_fixture__";
const evidence = root + "/demo.guards.evidence";
const entry = evidence + "/KI-1";
const [first, middle, last] = [1, 2, 3].map((day) => "2026120" + day + "T000000Z-001");
const sha = (text) => createHash("sha256").update(text).digest("hex");
const description = sha("A charge stays within its limit.");

function record(limit) {
  const rule = "Limit == charges <= " + limit;
  const fileHash = sha(rule + "\n");
  return {
    schema_version: 1,
    outcome: "pass",
    checker: { pinned: true, mode: "local" },
    model: [{ path: "Rules.tla", sha256: fileHash }],
    property: {
      sha256: description,
      rules: [{ name: "Limit", definition_sha256: sha(rule), full_definition_sha256: fileHash, full_definition_covers: "file" }],
    },
  };
}

function approval(result) {
  const [[name, digest]] = result.property.rules.map((rule) => [rule.name, rule.full_definition_sha256]);
  return {
    token: sha(JSON.stringify({ property: description, rules: [[name, digest]] })),
    property_sha256: description,
    rules: [{ name, definition_sha256: digest }],
    approved_at: "2026-12-02",
  };
}

function scan(before, damaged, after) {
  const dirs = { [root]: ["demo.guards.evidence"], [evidence]: ["KI-1"], [entry]: [first, middle, last] };
  const files = Object.fromEntries([[first, before], [middle, damaged], [last, after]].map(
    ([attempt, result]) => [entry + "/" + attempt + "/result.json", JSON.stringify(result)],
  ));
  const preload = `
    import fs from "node:fs";
    const dirs = ${JSON.stringify(dirs)};
    const files = ${JSON.stringify(files)};
    const { readdirSync, readFileSync } = fs;
    fs.readdirSync = (file, ...args) => dirs[file] ?? readdirSync(file, ...args);
    fs.readFileSync = (file, ...args) => files[file] ?? readFileSync(file, ...args);
  `;
  return spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(preload), cli, root], {
    encoding: "utf8",
  });
}

const cases = {
  "the approval's description hash is null": (record) => {
    record.property_approval = { ...approval(record), property_sha256: null };
  },
  "the approval's rule list has an invalid digest": (record) => {
    record.property_approval = approval(record);
    record.property_approval.rules[0].definition_sha256 = "not-a-sha256";
  },
  "a stale result with a null property": (record) => {
    record.outcome = "stale";
    record.checker = { pinned: false, mode: null };
    record.property = null;
  },
  "a blocked result with a null model hash and no recorded read or link failure": (record) => {
    record.outcome = "blocked";
    record.checker = { pinned: false, mode: null };
    record.property = null;
    record.model[0].sha256 = null;
  },
};

for (const [shape, damage] of Object.entries(cases)) {
  test("P-11.2 reports and compares around " + shape, () => {
    const damaged = record(2);
    damage(damaged);
    const { status, stdout, stderr } = scan(record(1), damaged, record(2));
    assert.equal(stderr, "");
    const lines = stdout.trimEnd().split("\n");
    assert.deepEqual({
      status,
      diagnosed: lines.some((line) => line.startsWith("demo KI-1 " + middle + ": cannot be compared: ")),
      compared: lines.includes("demo KI-1: " + first + " -> " + last + ": changed Limit"),
    }, { status: 1, diagnosed: true, compared: true }, stdout);
  });
}
