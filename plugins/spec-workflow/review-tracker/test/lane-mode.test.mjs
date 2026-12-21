// Lane mode (review-tracker.mjs --lane): a review lane hands in its findings through submit_review, which checks them
// against the receipt rules and the lane's stance and writes them to the attempt's spool; record_result ingests them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(TD, "../server/review-tracker.mjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-lane-"));
Object.assign(process.env, {
  REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_REX: "0",
  REVIEW_TRACKER_NO_FSYNC: "1",
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TD, "../companions"),
});
const { tools } = await import(SERVER);
const { reviewSkeleton } = await import("../server/prompts.mjs");

function lane(cfg, calls) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...(cfg ? { SPEC_LANE_CONFIG: cfg } : {}) };
    delete env.REVIEW_TRACKER_NO_STDIO;
    if (!cfg) delete env.SPEC_LANE_CONFIG;
    const child = spawn(process.execPath, [SERVER, "--lane"], { env, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      out += d;
      const got = out.split("\n").filter(Boolean);
      if (got.length >= calls.length) { child.kill(); resolve(got.map((l) => JSON.parse(l))); }
    });
    child.on("error", reject);
    calls.forEach((c, i) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i + 1, ...c }) + "\n"));
  });
}
const submit = (args) => ({ method: "tools/call", params: { name: "submit_review", arguments: args } });

function newRun(name, lanes, extra = {}) {
  const base = path.join(root, name);
  fs.mkdirSync(base, { recursive: true });
  const run = tools.create_run.run({ name, lanes, base_dir: base, ...extra });
  const prompt = path.join(base, "prompt.md");
  fs.writeFileSync(prompt, "review this\n");
  return { run_id: run.run_id, base, prompt };
}

const good = (rev, extra = {}) => ({
  schema_version: 1, reviewed_revision: rev,
  findings: [{ local_id: "D1", severity: "MAJOR", realism: "EXPECTED", description: "plan:3 skips the migration", evidence: "read plan.md:3",
    scope_kind: "requirement", scope_ref: "AC-2", trigger: "any upgrade", consequence: "data unreadable", ...extra }],
});

test("lane mode exposes only submit_review, and nothing without a lane config", async () => {
  const [none] = await lane(null, [{ method: "tools/list" }]);
  assert.deepEqual(none.result.tools, []);
  const r = newRun("list", [{ lane: "codex", role: "verify" }]);
  const a = tools.assign_task.run({ run_id: r.run_id, lane: "codex", prompt_file: r.prompt });
  assert.match(a.command, /^SPEC_LANE_CONFIG='/);
  const [list, orch, init] = await lane(a.lane_config, [
    { method: "tools/list" },
    { method: "tools/call", params: { name: "gate_status", arguments: { run_id: r.run_id } } },
    { method: "initialize", params: {} },
  ]);
  assert.deepEqual(list.result.tools.map((t) => t.name), ["submit_review"]);
  assert.match(orch.error.message, /unknown tool "gate_status"/);
  assert.equal(init.result.serverInfo.name, "spec-lane");
});

test("a bad submission is refused with a usable message; a good one is ingested by record_result", async () => {
  const r = newRun("flow", [{ lane: "codex", role: "verify" }]);
  const a = tools.assign_task.run({ run_id: r.run_id, lane: "codex", prompt_file: r.prompt });
  const cfg = JSON.parse(fs.readFileSync(a.lane_config, "utf8"));
  const rev = cfg.target?.snapshot ?? "rev-1";
  const [shape, rules, ok] = await lane(a.lane_config, [
    submit({ schema_version: 1, reviewed_revision: rev, findings: [{ local_id: "D1", severity: "HUGE" }] }),
    submit(good(rev, { realism: "EDGE" })),
    submit(good(rev)),
  ]);
  assert.equal(shape.result.isError, true);
  assert.match(shape.result.content[0].text, /findings\.0\.severity: must be one of/);
  assert.match(shape.result.content[0].text, /description: required/);
  assert.equal(rules.result.isError, true);
  assert.match(rules.result.content[0].text, /D1: an EDGE finding is MINOR or NOTE/);
  assert.match(rules.result.content[0].text, /D1: an EDGE finding names the production signal/);
  assert.notEqual(ok.result.isError, true, ok.result.content[0].text);
  assert.equal(JSON.parse(ok.result.content[0].text).final_line, "VERDICT: FIX-FIRST (1 must-fix)");
  // the answer lost its last line: the verdict still comes from the submission
  fs.writeFileSync(a.output_file, "## Findings\nD1 ...\n");
  const rec = tools.record_result.run({ run_id: r.run_id, lane: "codex" });
  assert.ok(rec, "recorded");
  const state = JSON.parse(fs.readFileSync(path.join(r.base, "review-run/tracker.json"), "utf8"));
  const res = state.lanes.codex.results.at(-1);
  assert.equal(res.review_source, "submit_review");
  assert.equal(res.verdict, "FIX-FIRST");
  assert.equal(res.must_fix, 1);
  assert.equal(res.review_reconciliation.error, undefined);
  assert.equal(res.review_reconciliation.findings[0].local_id, "D1");
});

test("a gate defect must be MAJOR, EXPECTED and requirement-scoped", async () => {
  const r = newRun("gate-defect", [{ lane: "codex", role: "verify" }]);
  const a = tools.assign_task.run({ run_id: r.run_id, lane: "codex", prompt_file: r.prompt });
  const rev = JSON.parse(fs.readFileSync(a.lane_config, "utf8")).target?.snapshot ?? "rev-1";
  const minor = { schema_version: 1, reviewed_revision: rev, findings: [{ local_id: "G1", severity: "MINOR", realism: "EXPECTED", description: "AC-1 check selector matches no test", evidence: "ran it: 0 tests, exit 0", gate_defect: true }] };
  const [low, scope, edge, ok] = await lane(a.lane_config, [
    submit(minor),
    submit(good(rev, { gate_defect: true, scope_kind: "new_scope" })),
    submit(good(rev, { gate_defect: true, realism: "EDGE", signal: "s" })),
    submit(good(rev, { gate_defect: true })),
  ]);
  assert.match(low.result.content[0].text, /G1: a gate defect is MAJOR or CRITICAL/);
  assert.match(scope.result.content[0].text, /D1: a gate defect has scope_kind requirement/);
  assert.match(edge.result.content[0].text, /D1: a gate defect is EXPECTED, never EDGE/);
  assert.notEqual(ok.result.isError, true, ok.result.content[0].text);
  assert.equal(JSON.parse(ok.result.content[0].text).final_line, "VERDICT: FIX-FIRST (1 must-fix)");
});

test("attack lanes: at most 5, each with an experiment, and no verdict line", async () => {
  const r = newRun("attack", [{ lane: "codex", role: "verify" }, { lane: "claude", role: "attack" }], { mode: "combo" });
  const a = tools.assign_task.run({ run_id: r.run_id, lane: "claude", prompt_file: r.prompt });
  const rev = JSON.parse(fs.readFileSync(a.lane_config, "utf8")).target?.snapshot ?? "rev-1";
  const six = { schema_version: 1, reviewed_revision: rev, findings: Array.from({ length: 6 }, (_, i) => ({ local_id: `A${i}`, severity: "MINOR", realism: "EXPECTED", description: "d", evidence: "e" })) };
  const [many, ok] = await lane(a.lane_config, [submit(six), submit({ ...six, findings: six.findings.slice(0, 2).map((f) => ({ ...f, experiment: "run x" })) })]);
  assert.match(many.result.content[0].text, /at most 5 attacks/);
  assert.match(many.result.content[0].text, /A0: an attack names the cheapest experiment/);
  assert.equal(JSON.parse(ok.result.content[0].text).final_line, null);
});

test("a submission for another attempt, or with a wrong token, falls back to the output", async () => {
  const r = newRun("stale", [{ lane: "codex", role: "verify" }]);
  const a = tools.assign_task.run({ run_id: r.run_id, lane: "codex", prompt_file: r.prompt });
  const cfg = JSON.parse(fs.readFileSync(a.lane_config, "utf8"));
  fs.writeFileSync(cfg.spool, JSON.stringify({ attempt_id: cfg.attempt_id, token: "wrong", review: good("x"), verdict: "SHIP", must_fix: 0 }));
  fs.writeFileSync(a.output_file, "nothing\nVERDICT: SHIP\n");
  tools.record_result.run({ run_id: r.run_id, lane: "codex" });
  const state = JSON.parse(fs.readFileSync(path.join(r.base, "review-run/tracker.json"), "utf8"));
  assert.equal(state.lanes.codex.results.at(-1).review_source, "output");
});

test("the lane contract asks for diff_scope only where the prompt scopes the cycle", () => {
  const r = newRun("diff-contract", [{ lane: "codex", role: "verify" }]);
  const a = tools.assign_task.run({ run_id: r.run_id, lane: "codex", prompt_file: r.prompt });
  assert.match(a.prompt_skeleton, /Only when this prompt has a 'Scope of this cycle' section, diff_scope/);
  assert.doesNotMatch(a.prompt_skeleton, /In a cycle that reviews a diff, diff_scope/);
});

test("a prompt that makes submit_review demand a diff tag carries the Scope of this cycle heading; a plain gate prompt does not", () => {
  const head = /^## Scope of this cycle/m;
  assert.match(reviewSkeleton({ stage: "ralplan", role: "discover", lane: "claude-blind", planDiffCmd: "git diff a b" }), head);
  assert.match(reviewSkeleton({ stage: "gate", role: "verify", lane: "codex", monotonicGate: true, fixOnly: true }), head);
  for (const role of ["verify", "discover"]) assert.doesNotMatch(reviewSkeleton({ stage: "gate", role, lane: "codex", monotonicGate: true }), head, role);
  assert.doesNotMatch(reviewSkeleton({ stage: "pr", role: "discover", lane: "claude-blind" }), head);
});
