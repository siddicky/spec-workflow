import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const recorder = fileURLToPath(new URL(
  "../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url,
));
const fixture = fileURLToPath(new URL("./fixtures/tlc/checkout/", import.meta.url));
const sha = (value) => createHash("sha256").update(value).digest("hex");

test("a rule edit after a multiline comment requires approval", (t) => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-comment-approval-")));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  };
  for (const key of [
    "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "TLC_CMD",
    "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GUARD_RECORD_NOW",
  ]) delete env[key];

  const git = (...args) => {
    const run = spawnSync("git", [
      "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
      "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
    ], { cwd: repo, env, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };

  git("init", "-q");
  fs.writeFileSync(path.join(repo, "source.js"), "function covered() {\n  return 1;\n}\n");
  git("add", "source.js");
  git("commit", "-qm", "Add covered function");
  const head = git("rev-parse", "HEAD");

  const specs = path.join(repo, ".claude/specs");
  const model = path.join(specs, "demo.guards/KI-1");
  fs.mkdirSync(path.dirname(model), { recursive: true });
  fs.cpSync(fixture, model, { recursive: true });
  fs.writeFileSync(path.join(specs, "demo.md"), "# Demo\n> Status: APPROVED by user on 2026-12-01\n");
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), [
    "# Known issues",
    "",
    "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
    "|---|---|---|---|---|---|",
    "| KI-1 | plan | retry | extra charge | send the same key | open |",
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(model, "Coverage.json"), JSON.stringify({
    schema_version: 1,
    repos: { repo: { synced: head } },
    items: [{
      repo: "repo", path: "source.js", symbol: "covered",
      definition: "^function covered\\(", lines: [1, 3],
    }],
  }));

  const ruleFile = path.join(model, "Rules.tla");
  const original = fs.readFileSync(ruleFile, "utf8");
  const rule = (limit) => [
    "AtMostOneCharge ==",
    "  /\\ charges <= 1",
    "(*",
    "Example == TRUE",
    "*)",
    `  /\\ attempts <= ${limit}`,
  ].join("\n");
  const writeRule = (limit) => fs.writeFileSync(ruleFile, original.replace(
    "AtMostOneCharge == charges <= 1", () => rule(limit),
  ));

  const preload = path.join(specs, "pinned-pass.mjs");
  fs.writeFileSync(preload, String.raw`
import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const spawnSync = cp.spawnSync;
cp.spawnSync = (cmd, args, opts) => {
  if (cmd !== "sh" || !args[0].endsWith("/tlc-check.sh")) {
    return spawnSync(cmd, args, opts);
  }
  const pin = args[1];
  for (const run of ["normal", "witness", "broken"]) {
    const base = path.join(opts.env.TLC_EVIDENCE_DIR, pin + "." + run);
    fs.writeFileSync(base + ".out", run + "\n");
    fs.writeFileSync(base + ".rc", run === "normal" ? "0\n" : "12\n");
  }
  return {
    status: 0,
    signal: null,
    stderr: Buffer.alloc(0),
    stdout: Buffer.from([
      "tlc-check: checker mode local",
      "tlc-check: checker jar sha256 " + "a".repeat(64) + " pinned yes tla2tools 1.7.4",
      "tlc-check: checker runtime openjdk 21",
      pin + ": negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)",
      pin + ": holds",
      "",
    ].join("\n")),
  };
};
syncBuiltinESMExports();
`);

  const record = () => spawnSync(process.execPath, [
    "--import", pathToFileURL(preload).href,
    recorder, specs, "demo", "KI-1", model, "--commit", head,
  ], { cwd: repo, env, encoding: "utf8" });
  const evidence = path.join(specs, "demo.guards.evidence/KI-1");
  const latest = () => {
    const dir = path.join(evidence, fs.readdirSync(evidence).sort().at(-1));
    return { dir, result: JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8")) };
  };

  writeRule(2);
  const baseline = record();
  assert.equal(baseline.status, 0, baseline.stderr || baseline.stdout);
  assert.equal(latest().result.outcome, "pass");
  assert.equal(latest().result.checker.pinned, true);

  writeRule(3);
  const token = sha(JSON.stringify({
    property: sha(fs.readFileSync(path.join(model, "Property.md"))),
    rules: [["AtMostOneCharge", sha(rule(3))]],
  }));
  const edited = record();
  assert.equal(edited.status, 2, edited.stderr || edited.stdout);
  const { dir, result } = latest();
  assert.equal(result.outcome, "blocked");
  assert.equal(result.reason, `property changed; not approved (approve with --approve-property ${token})`);
  assert.deepEqual(fs.readdirSync(dir), ["result.json"]);
});
