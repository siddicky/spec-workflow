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
const first = "20261201T000000Z-001";
const second = "20261202T000000Z-001";
const sha = (text) => createHash("sha256").update(text).digest("hex");
const description = sha("A charge stays within its limit.");
const safeText = "Safe == TRUE";
const safeHash = sha(safeText);

function record(prefix, tail, safeHasFull = true) {
  const shortText = "Limit == charges <= " + prefix;
  const ruleText = shortText + "\n\n   /\\ charges <= " + tail;
  const rules = [
    {
      name: "Limit",
      definition_sha256: sha(shortText),
      full_definition_sha256: sha(ruleText),
      full_definition_covers: "rule",
    },
    {
      name: "Safe",
      definition_sha256: safeHash,
      ...(safeHasFull ? { full_definition_sha256: safeHash, full_definition_covers: "rule" } : {}),
    },
  ];
  return {
    schema_version: 1,
    outcome: "pass",
    checker: { pinned: true, mode: "local" },
    model: [{ path: "Rules.tla", sha256: sha(ruleText + "\n\n" + safeText) }],
    property: { sha256: description, rules },
  };
}

function scan(earlier, later) {
  const dirs = { [root]: ["demo.guards.evidence"], [evidence]: ["KI-1"], [entry]: [first, second] };
  const files = {
    [entry + "/" + first + "/result.json"]: JSON.stringify(earlier),
    [entry + "/" + second + "/result.json"]: JSON.stringify(later),
  };
  const preload = `
    import fs from "node:fs";
    const dirs = ${JSON.stringify(dirs)};
    const files = ${JSON.stringify(files)};
    const { readdirSync, readFileSync } = fs;
    fs.readdirSync = (file, ...args) => dirs[file] ?? readdirSync(file, ...args);
    fs.readFileSync = (file, ...args) => files[file] ?? readFileSync(file, ...args);
  `;
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["--import", "data:text/javascript," + encodeURIComponent(preload), cli, root],
    { encoding: "utf8" },
  );
  return { status, stdout, stderr };
}

test("P-11.4 an approval of older text does not cover a recorded full definition", () => {
  const earlier = record(1, 1);
  const later = record(3, 3, false);
  const approved = record(3, 2);
  const rules = approved.property.rules.map((rule) => [rule.name, rule.definition_sha256]);
  later.property_approval = { token: sha(JSON.stringify({ property: description, rules })) };

  assert.deepEqual(scan(earlier, later), {
    status: 1,
    stdout: "demo KI-1: " + first + " -> " + second + ": changed Limit\n",
    stderr: "",
  });
});
