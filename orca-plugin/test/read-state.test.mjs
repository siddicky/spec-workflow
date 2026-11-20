import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readBoard, readRun, resolveRoots, signature } from "../lib/read-state.mjs";
import { deriveStage, parseKnownIssues, parseStatus } from "../lib/stage.mjs";
import { makeFixtures } from "./fixtures.mjs";

let fx;
before(() => {
  fx = makeFixtures();
});
after(() => fx.cleanup());

const row = (board, slug) => board.rows.find((r) => r.slug === slug);

test("a draft spec resumes the interview, no paid lanes", () => {
  const r = row(readBoard(fx.repo), "draft-idea");
  assert.equal(r.stage, 1);
  assert.match(r.label, /Interview paused/);
  assert.equal(r.next, `/spec-workflow:spec-interview --resume ${path.join(fx.specs, "draft-idea.md")}`);
  assert.equal(r.paid, false);
  assert.equal(r.stages.spec, "active");
});

test("an open review with a HELD gate resumes spec-ralplan and carries the PARTIAL fix", () => {
  const r = row(readBoard(fx.repo), "checkout-fix");
  assert.equal(r.stage, 2);
  assert.equal(r.label, "Review in progress · cycle 2/3 · gate HELD");
  assert.equal(r.next, `/spec-workflow:spec-ralplan ${path.join(fx.specs, "checkout-fix.md")} --resume r-1111`);
  assert.equal(r.paid, true);
  assert.equal(r.stages.review, "active");
  assert.deepEqual(r.residue.map((x) => x.text), ["F-001 MAJOR fix PARTIAL"]);
  assert.equal(r.review.gate_count, 1);
});

test("the review run detail groups findings, drops merged ones and tags EDGE", () => {
  const v = readRun(fx.repo, { slug: "checkout-fix", scope: "repo", kind: "review" });
  assert.deepEqual(v.findings.map((f) => [f.id, f.edge]), [["F-001", false], ["F-002", true]]);
  assert.equal(v.findings[1].description, "process dies between write and send");
  assert.deepEqual(v.lanes.map((l) => [l.id, l.role, l.status, l.verdict]), [["codex", "verify", "returned", "FIX-FIRST"], ["muse", "discover", "running", null]]);
  assert.equal(v.gate.gate, "HELD");
});

test("a mid-wave build shows wave, cap and the last recorded gate, with residue from the override and known issues", () => {
  const r = row(readBoard(fx.repo), "alert-card");
  assert.equal(r.stage, 3);
  assert.equal(r.label, "Build in progress · wave 2/5");
  assert.equal(r.next, `/spec-workflow:spec-ralph ${path.join(fx.specs, "alert-card.plan.md")}`);
  assert.deepEqual(r.residue.map((x) => x.kind), ["override", "known-issues"]);
  assert.equal(r.residue[1].text, "1 known issue, shipping with them");
  const b = readRun(fx.repo, { slug: "alert-card", scope: "repo", kind: "build" });
  assert.equal(b.waves[0].gate.status, "HELD");
  assert.deepEqual(b.waves[0].merge.checks, [{ cmd: "bash check.sh", exit: 0, preexisting: false }]);
  assert.deepEqual(b.lanes.map((l) => l.phase), ["green", "red"]);
});

test("a build tracker of another slug is not this slug's build", () => {
  const r = row(readBoard(fx.repo), "checkout-fix");
  assert.equal(r.build, null);
});

test("a workspace lists its own specs and the focused repo's, and reads the newest build from state.json", () => {
  const roots = resolveRoots(fx.api);
  assert.equal(roots.workspace, fx.ws);
  const board = readBoard(fx.api);
  assert.deepEqual(board.rows.map((r) => [r.scope, r.slug]), [["workspace", "sync"], ["repo", "api-only"]]);
  const sync = row(board, "sync");
  assert.equal(sync.multi_repo, true);
  assert.equal(sync.build.run_id, "i-3333");
  assert.equal(sync.label, "Build in progress · wave 1/8");
  assert.equal(sync.next, `/spec-workflow:spec-ralph ${path.join(fx.ws, ".claude/specs/sync.plan.md")} --workspace ${fx.ws}`);
  assert.deepEqual(Object.keys(board.claims), ["api"]);
  assert.equal(row(board, "api-only").label, "Ready to plan");
});

test("the signature changes when a tracker changes", () => {
  const a = signature(fx.repo);
  const p = path.join(fx.repo, ".spec-ralph", "tracker.json");
  const t = JSON.parse(fs.readFileSync(p, "utf8"));
  t.revision += 1;
  t.extra = "x";
  fs.writeFileSync(p, JSON.stringify(t));
  assert.notEqual(signature(fx.repo), a);
});

test("status lines and known-issues rows parse", () => {
  assert.deepEqual(parseStatus("# x\n> Status: APPROVED by user on 2026-11-10 (override: gate HELD; residue F-1)\n"), {
    raw: "APPROVED by user on 2026-11-10 (override: gate HELD; residue F-1)",
    approved: true,
    draft: false,
    traced: false,
    override: "gate HELD; residue F-1",
  });
  assert.equal(parseStatus("# x\nno status"), null);
  const ki = parseKnownIssues("| KI-3 | plan F-1 | a | b | c | hit 2026-11-12: card stuck |\n| KI | From |");
  assert.deepEqual(ki.map((k) => [k.id, k.kind]), [["KI-3", "hit"]]);
});

test("a known issue that fired routes to spec-deep-dive ahead of everything else", () => {
  const r = deriveStage({
    slug: "s",
    files: {
      spec: "# s\n> Status: APPROVED by user on 2026-11-01\n",
      plan: "# s\n> Status: APPROVED by user on 2026-11-01\n",
      knownIssues: "| KI-1 | plan F-1 | t | sig | fix | hit 2026-11-12: seen in prod |",
    },
  });
  assert.equal(r.stage, 0);
  assert.equal(r.label, "Known issue fired: KI-1");
  assert.equal(r.paid, false);
});

test("a plan that ended review without approval offers spec-ralplan again; a light review builds with --light", () => {
  const draft = deriveStage({ slug: "s", paths: { spec: "/p/s.md", plan: "/p/s.plan.md" }, files: { spec: "#\n> Status: APPROVED by user on x\n", plan: "#\n> Status: DRAFT\n" }, review: { status: "closed", gate: { gate: "HELD" }, findings: [] } });
  assert.equal(draft.label, "Review ended without approval");
  assert.equal(draft.next, "/spec-workflow:spec-ralplan /p/s.md");
  const light = deriveStage({ slug: "s", paths: { spec: "/p/s.md", plan: "/p/s.plan.md" }, files: { spec: "#\n> Status: APPROVED by user on x\n", plan: "#\n> Status: APPROVED by user on y\n" }, review: { status: "closed", mode: "light", gate: { gate: "OPEN" }, findings: [] } });
  assert.equal(light.next, "/spec-workflow:spec-ralph /p/s.plan.md --light");
});

test("a finished build has no next command", () => {
  const r = deriveStage({
    slug: "s",
    files: { spec: "#\n> Status: APPROVED by user on x\n", plan: "#\n> Status: APPROVED by user on y\n" },
    build: { status: "closed", outcome: "complete", wave: 3, waves: [] },
  });
  assert.equal(r.label, "Build finished: complete");
  assert.equal(r.next, null);
  assert.equal(r.go, false);
  assert.equal(r.stages.build, "done");
});
