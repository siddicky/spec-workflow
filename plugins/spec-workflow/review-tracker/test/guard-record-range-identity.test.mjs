import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = (name) => fileURLToPath(new URL(
  `../../skills/spec-guard/scripts/${name}.mjs`, import.meta.url,
));
const fixture = fileURLToPath(new URL("./fixtures/tlc/checkout/", import.meta.url));
const sha = (value) => createHash("sha256").update(value).digest("hex");

function recheck(t, { currentRanges, rollback = false }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-range-identity-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    TLC_CMD: "/bin/false",
  };
  for (const key of [
    "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GUARD_RECORD_NOW",
    "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER",
  ]) delete env[key];

  const run = (cmd, args) => spawnSync(cmd, args, { cwd: root, env, encoding: "utf8" });
  const git = (...args) => {
    const result = run("git", [
      "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
      "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
    ]);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };

  const source = ["function covered() {", "  return 1;", "}"];
  fs.writeFileSync(path.join(root, "source.js"), `${source.join("\n")}\n`);
  git("init", "-q");
  git("add", "source.js");
  git("commit", "-qm", "Add covered function");
  const head = git("rev-parse", "HEAD");

  const specs = path.join(root, ".claude/specs");
  const model = path.join(specs, "demo.guards/KI-1");
  fs.mkdirSync(path.dirname(model), { recursive: true });
  fs.cpSync(fixture, model, { recursive: true });
  fs.writeFileSync(path.join(specs, "demo.md"), "# Demo\n> Status: APPROVED by user on 2026-11-01\n");
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), [
    "# Known issues",
    "",
    "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
    "|---|---|---|---|---|---|",
    "| KI-1 | plan | retry | extra charge | send the same key | guarded 2026-11-01 |",
    "",
  ].join("\n"));

  const item = { repo: "repo", path: "source.js", symbol: "covered" };
  fs.writeFileSync(path.join(model, "Coverage.json"), JSON.stringify({
    schema_version: 1,
    repos: { repo: { synced: head } },
    items: currentRanges.map((end) => ({
      ...item, definition: "^function covered\\(", lines: [1, end],
    })),
  }));
  const report = run(process.execPath, [script("guard-maintain"), "report", model]);
  assert.equal(report.status, 0, report.stderr || report.stdout);
  assert.match(report.stdout, /drift: 0 finding\(s\)/);

  const history = path.join(specs, "demo.guards.evidence/KI-1");
  const prior = "20261101T000000Z-001";
  fs.mkdirSync(path.join(history, prior), { recursive: true });
  fs.writeFileSync(path.join(history, prior, "result.json"), JSON.stringify({
    schema_version: 1, entry: "KI-1", slug: "demo", attempt: prior,
    outcome: "pass", date: "2026-11-01", checker: { mode: "local", pinned: true },
    property: {
      sha256: sha(fs.readFileSync(path.join(model, "Property.md"))),
      rules: [{
        name: "AtMostOneCharge",
        definition_sha256: sha("AtMostOneCharge == charges <= 1"),
      }],
    },
    coverage: {
      repos: { repo: { synced: head, head } },
      items: [2, 3].map((end) => {
        const body = rollback ? [source[0], "  return 2;", source[2]] : source;
        const hash = sha(body.slice(0, end).join("\n"));
        return {
          ...item, synced_sha256: hash, head_sha256: hash,
          head_path: "source.js", head_line: 1, drift: null,
        };
      }),
      report: [], new_writers: [],
    },
  }));

  const check = run(process.execPath, [
    script("guard-record"), specs, "demo", "KI-1", model, "--commit", head, "--check",
  ]);
  const entries = fs.readdirSync(history).filter((name) => name !== prior);
  assert.equal(entries.length, 1, check.stderr || check.stdout);
  const attempt = path.join(history, entries[0]);
  const result = JSON.parse(fs.readFileSync(path.join(attempt, "result.json"), "utf8"));
  return { check, result, files: fs.readdirSync(attempt) };
}

test("--check reaches the checker after only reordering unchanged covered ranges", (t) => {
  const { check, result, files } = recheck(t, { currentRanges: [3, 2] });
  assert.deepEqual(result.coverage.report, [], result.reason);
  assert.equal(check.status, 2, check.stderr);
  assert.ok(files.includes("runner.json"), "the checker ran");
});

test("--check detects rollback of a retained range after removing its sibling", (t) => {
  const { check, result, files } = recheck(t, { currentRanges: [2], rollback: true });
  assert.equal(result.outcome, "stale", result.reason);
  assert.equal(check.status, 4, check.stderr);
  assert.match(result.reason, /changed covered source\.js:1/);
  assert.deepEqual(files, ["result.json"]);
});
