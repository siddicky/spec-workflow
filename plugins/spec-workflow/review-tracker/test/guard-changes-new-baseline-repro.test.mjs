import { after, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { cleanChildEnv, setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

let env;
after(() => env.cleanup());
env = setupTestEnv("rt-changes-baseline-");
const scripts = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts");
const { approvalToken } = await import(new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url));
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
const [older, missing, baseline] = [1, 2, 3].map((n) => `2026120${n}T000000Z-001`);
const date = "2026-12-03";
const modulePath = "lib/Policy.tla";
const rulesHash = sha("Rules.tla");
const description = sha("Property.md");
const ruleHashes = [["Safe", rulesHash]];
const own = approvalToken(description, ruleHashes);

for (const [name, emptyFolder, fallback] of [
  ["the missing result's folder remains", true, false],
  ["the fallback approval covers the changed module", false, true],
]) {
  test(name, () => {
    const specsDir = path.join(env.root, name);
    const entry = path.join(specsDir, "demo.guards.evidence", "KI-1");
    function store(id, record) {
      const dir = path.join(entry, id);
      fs.mkdirSync(dir, { recursive: true });
      if (record) fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(record));
    }
    const definitions = { Safe: { file: "Rules.tla", sha256: sha("Safe == TRUE") } };
    const reads = fallback
      ? { definitions: null, problem: "Budget.tla extends Policy, which cannot be read" }
      : { definitions, problem: null };
    const record = (moduleHash) => ({
      outcome: "pass",
      checker: { mode: "local", pinned: true },
      property: {
        sha256: description,
        rules: [{ name: "Safe", definition_sha256: definitions.Safe.sha256,
          full_definition_sha256: rulesHash, full_definition_covers: "file" }],
      },
      model: [{ path: "Rules.tla", sha256: rulesHash },
        ...(fallback ? [{ path: modulePath, sha256: moduleHash }] : [])],
      rule_reads: reads,
    });
    const token = approvalToken(own, [[`missing ${missing}`, ""],
      fallback ? [`file ${modulePath}`, sha("new")] : ["definition Safe", definitions.Safe.sha256]]);
    store(older, record(sha("old")));
    if (emptyFolder) store(missing, null);
    store(baseline, {
      ...record(sha("new")),
      baseline_approval: { token, missing: [missing], approved_at: date },
      property_approval: { token: own, property_sha256: description,
        rules: [{ name: "Safe", definition_sha256: rulesHash }], approved_at: date, words: "Approve a new baseline" },
      ...(fallback ? {} : { reads_approval: { token, definitions, approved_at: date } }),
    });

    const result = spawnSync(process.execPath, [path.join(scripts, "guard-changes.mjs"), specsDir],
      { encoding: "utf8", env: cleanChildEnv() });
    assert.ifError(result.error);
    assert.deepEqual({ status: result.status, stdout: result.stdout, stderr: result.stderr },
      { status: 0, stdout: "", stderr: "" });
  });
}
