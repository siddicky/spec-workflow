// Builds fixture projects in a temp dir: a repo with a draft spec, an open review whose gate is HELD and a mid-wave
// build; and a workspace with a multi-repo build. Paths inside trackers are absolute, so they are written per run.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const write = (p, body) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, typeof body === "string" ? body : JSON.stringify(body, null, 2));
};
const doc = (title, status, rest = "") => `# ${title}\n> Status: ${status}\n\n${rest}`;

export function makeFixtures() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sw-orca-")));
  const repo = path.join(tmp, "solo");
  const specs = path.join(repo, ".claude", "specs");

  // 1. draft spec
  write(path.join(specs, "draft-idea.md"), doc("Draft idea", "DRAFT (interview stopped)"));

  // 2. open review, gate HELD, one PARTIAL fix and an EDGE finding; one known issue that fired
  write(path.join(specs, "checkout-fix.md"), doc("Checkout fix", "APPROVED by user on 2026-11-10"));
  write(path.join(specs, "checkout-fix.plan.md"), doc("Checkout fix plan", "DRAFT"));
  write(path.join(repo, "review-run", "tracker.json"), {
    run_id: "r-1111",
    name: "checkout-fix-plan",
    mode: "combo",
    status: "open",
    cycle: 2,
    cycle_cap: 3,
    revision: 40,
    artifact_path: path.join(specs, "checkout-fix.plan.md"),
    lanes: {
      codex: { role: "verify", effort: "xhigh", status: "returned", results: [{ cycle: 2, verdict: "FIX-FIRST" }] },
      muse: { role: "discover", effort: "high", status: "running", results: [] },
    },
    findings: [
      { id: "F-001", severity: "MAJOR", disposition: "ADOPTED", lane: "codex", cycle_added: 1, description: "Retry loses the idempotency key", attestations: [{ lane: "codex", stance: "PARTIAL" }] },
      { id: "F-002", severity: "MINOR", disposition: "ADOPTED", lane: "muse", cycle_added: 1, description: "[EDGE] process dies between write and send" },
      { id: "F-003", severity: "MAJOR", disposition: "DUPLICATE", merged_into: "F-001", description: "dup" },
    ],
    gate_evaluations: [{ ts: "2026-11-10T10:00:00Z", cycle: 1, gate: "HELD", reasons: ["1 ADOPTED CRITICAL/MAJOR not verified fixed: F-001"], warnings: [] }],
  });

  // 3. mid-wave build of another slug in the same repo
  write(path.join(specs, "alert-card.md"), doc("Alert card", "APPROVED by user on 2026-11-09"));
  write(path.join(specs, "alert-card.plan.md"), doc("Alert card plan", "APPROVED by user on 2026-11-09 (override: review gate HELD at cycle cap; residue F-010)"));
  write(
    path.join(specs, "alert-card.known-issues.md"),
    [
      "# Known issues: alert-card",
      "",
      "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
      "|---|---|---|---|---|---|",
      "| KI-1 | plan F-009 | process dies mid-send | card keeps its buttons | re-send from pending column | open |",
      "| KI-2 | wave 2 F-014 | Slack 429 burst | missing card | backoff | dropped 2026-11-09: fixed before ship |",
      "",
    ].join("\n"),
  );
  write(path.join(repo, ".spec-ralph", "tracker.json"), {
    kind: "implement",
    run_id: "i-2222",
    slug: "alert-card",
    status: "open",
    outcome: null,
    wave: 2,
    wave_cap: 5,
    revision: 12,
    integration_branch: "spec-ralph/alert-card-22222222/integration",
    tasks: [
      { id: "T-1", title: "DDL", status: "done", plan_step: "1" },
      { id: "T-2", title: "Poster", status: "pending", plan_step: "2" },
    ],
    lanes: [
      { id: "L-1", task_id: "T-1", wave: 1, status: "done", current_iter: 1 },
      { id: "L-2", task_id: "T-2", wave: 2, status: "running", current_iter: 1, phase: "red" },
    ],
    waves: [
      {
        n: 1,
        task_ids: ["T-1"],
        lanes: ["L-1"],
        merge: { head_sha: "abc", all_checks_passed: true, conflicts: [], verification: [{ cmd: "bash check.sh", exit: 0 }] },
        gate: { status: "HELD", reasons: ["F-002 not attested"], recorded_at: "2026-11-09T12:00:00Z" },
      },
      { n: 2, task_ids: ["T-2"], lanes: ["L-2"] },
    ],
  });

  // 4. workspace with a multi-repo build, and a repo inside it with its own spec
  const ws = path.join(tmp, "ws");
  write(path.join(ws, ".spec-workspace.json"), { id: "ws" });
  const api = path.join(ws, "api");
  fs.mkdirSync(path.join(api, ".git"), { recursive: true });
  const wspecs = path.join(ws, ".claude", "specs");
  write(path.join(wspecs, "sync.md"), doc("Sync", "APPROVED by user on 2026-11-11"));
  write(path.join(wspecs, "sync.plan.md"), doc("Sync plan", "APPROVED by user on 2026-11-11", "## Repos\n\n- api\n- web\n"));
  const runDir = path.join(ws, ".spec-ralph", "runs", "33333333");
  write(path.join(runDir, "tracker.json"), {
    kind: "implement",
    run_id: "i-3333",
    slug: "sync",
    status: "open",
    wave: 1,
    wave_cap: 8,
    repos: { api: {}, web: {} },
    tasks: [{ id: "T-1", title: "API route", status: "running" }],
    lanes: [{ id: "L-1", task_id: "T-1", wave: 1, status: "running", current_iter: 2 }],
    waves: [{ n: 1, task_ids: ["T-1"], lanes: ["L-1"] }],
  });
  write(path.join(ws, ".spec-ralph", "state.json"), {
    version: 1,
    workspace: ws,
    builds: {
      "i-old": { slug: "sync", tracker: path.join(ws, ".spec-ralph", "runs", "00000000", "tracker.json"), status: "closed", created_at: "2026-11-01T00:00:00Z" },
      "i-3333": { slug: "sync", tracker: path.join(runDir, "tracker.json"), status: "open", created_at: "2026-11-11T00:00:00Z" },
    },
    reviews: {},
    claims: { api: { run_id: "i-3333", tracker: path.join(runDir, "tracker.json") } },
  });
  write(path.join(api, ".claude", "specs", "api-only.md"), doc("API only", "APPROVED by user on 2026-11-12"));

  return { tmp, repo, specs, ws, api, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}
