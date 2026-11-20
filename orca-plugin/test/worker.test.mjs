import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import activate, { deactivate } from "../main.mjs";
import { chooseAgent, commandFor, diffBoards, pickStatus } from "../lib/worker-logic.mjs";
import { makeFixtures } from "./fixtures.mjs";

let fx;
before(() => {
  fx = makeFixtures();
});
after(() => fx.cleanup());

// A stand-in for the `orca` object Orca passes to activate().
function mockOrca({ agents = [], workspacePath, accepted = true } = {}) {
  const calls = [];
  const handlers = new Map();
  const posts = [];
  const events = new Map();
  const host = {
    has: () => true,
    async call(method, params) {
      calls.push([method, params]);
      switch (method) {
        case "workspace.readContext":
          return { branch: "main", displayName: "solo", terminals: [] };
        case "workspace.list":
          return { workspaces: [{ id: "w-1", kind: "worktree", name: "solo", path: workspacePath, branch: "main", hostId: null }], truncated: false };
        case "agents.list":
          return { agents };
        case "terminal.sendText":
          return { accepted };
        case "agent.launch":
          return { terminalId: "t-new" };
        default:
          return { ok: true };
      }
    },
  };
  const orca = {
    api: { major: 1, minor: 6 },
    host,
    log: () => {},
    commands: { register: (id, fn) => handlers.set(`cmd:${id}`, fn) },
    events: { on: (e, fn) => events.set(e, fn) },
    panels: { handle: (name, fn) => handlers.set(name, fn), post: (event, payload) => posts.push({ event, payload }) },
    storage: {},
  };
  const request = (name, input) => handlers.get(name)(input, { panel: { id: "p1", surface: "panel", contributionId: "pipeline" }, signal: new AbortController().signal });
  return { orca, calls, posts, events, request, command: (id) => handlers.get(`cmd:${id}`)() };
}

const settle = () => new Promise((r) => setTimeout(r, 30));

test("board.get resolves the focused workspace's path and reads its board", async () => {
  const m = mockOrca({ workspacePath: fx.repo });
  activate(m.orca);
  try {
    const b = await m.request("board.get");
    assert.equal(b.focus.workspaceId, "w-1");
    assert.deepEqual(b.board.rows.map((r) => r.slug), ["alert-card", "checkout-fix", "draft-idea"]);
    await settle();
    const status = m.calls.find(([meth]) => meth === "statusBar.update");
    assert.equal(status[1].text, "alert-card · wave 2/5");
    assert.equal(status[1].id, "pipeline");
  } finally {
    deactivate();
  }
});

test("action.run refuses a paid stage without confirm, then sends spec-flow to an idle Claude terminal", async () => {
  const m = mockOrca({ workspacePath: fx.repo, agents: [{ terminalId: "t-1", agent: "claude", state: "waiting", stateStartedAt: 5, title: null }] });
  activate(m.orca);
  try {
    await assert.rejects(m.request("action.run", { slug: "checkout-fix", scope: "repo" }), (e) => e.code === "conflict");
    const res = await m.request("action.run", { slug: "checkout-fix", scope: "repo", confirmed: true });
    assert.deepEqual(res, { via: "terminal", terminalId: "t-1", command: `/spec-workflow:spec-flow ${path.join(fx.specs, "checkout-fix.md")}` });
    assert.deepEqual(m.calls.find(([meth]) => meth === "terminal.sendText")[1], { terminalId: "t-1", text: res.command, enter: true });
  } finally {
    deactivate();
  }
});

test("action.run starts a Claude agent when none is idle, and needs no confirm for a free stage", async () => {
  const m = mockOrca({ workspacePath: fx.repo, agents: [{ terminalId: "t-1", agent: "claude", state: "working", stateStartedAt: 5, title: null }] });
  activate(m.orca);
  try {
    const res = await m.request("action.run", { slug: "draft-idea", scope: "repo" });
    assert.equal(res.via, "launch");
    assert.deepEqual(m.calls.find(([meth]) => meth === "agent.launch")[1], { workspaceId: "w-1", agent: "claude", prompt: res.command });
  } finally {
    deactivate();
  }
});

test("action.run refuses a slug with nothing to start", async () => {
  const m = mockOrca({ workspacePath: fx.repo });
  activate(m.orca);
  try {
    await assert.rejects(m.request("action.run", { slug: "nope", scope: "repo" }), (e) => e.code === "invalid_params");
  } finally {
    deactivate();
  }
});

test("a tracker change is pushed to the panel and a recorded gate notifies", async () => {
  const m = mockOrca({ workspacePath: fx.repo });
  activate(m.orca);
  try {
    await settle();
    const before = m.posts.length;
    const p = path.join(fx.repo, "review-run", "tracker.json");
    const t = JSON.parse(fs.readFileSync(p, "utf8"));
    t.gate_evaluations.push({ cycle: 2, gate: "OPEN", reasons: [], warnings: [] });
    t.revision += 1;
    fs.writeFileSync(p, JSON.stringify(t));
    await new Promise((r) => setTimeout(r, 2600));
    assert.ok(m.posts.length > before, "board.changed posted");
    assert.equal(m.posts.at(-1).event, "board.changed");
    const note = m.calls.find(([meth, params]) => meth === "notifications.show" && /checkout-fix: review gate OPEN/.test(params.title));
    assert.ok(note, "gate notification shown");
  } finally {
    deactivate();
  }
});

test("pure helpers: agent choice, status bar, command, diff", () => {
  assert.equal(chooseAgent([{ terminalId: "a", agent: "codex", state: "waiting" }, { terminalId: null, agent: "claude", state: "done" }]), null);
  assert.equal(chooseAgent([{ terminalId: "a", agent: "claude", state: "blocked" }, { terminalId: "b", agent: "claude", state: "done", stateStartedAt: 2 }]).terminalId, "b");
  assert.deepEqual(pickStatus({ rows: [] }).text, "spec-workflow");
  assert.equal(pickStatus({ rows: [{ slug: "x", review: { status: "open", cycle: 1, cycle_cap: 3, gate: "HELD", run_id: "r" } }] }).tone, "warning");
  assert.equal(commandFor({ slug: "x", status: { spec: null, trace: "TRACED" }, paths: { spec: "/a/x.md", trace: "/a/x.trace.md" } }), "/spec-workflow:spec-flow x");
  const prev = { rows: [{ scope: "repo", slug: "x", label: "Review in progress", build: { status: "open", gate_at: null } }] };
  const next = { rows: [{ scope: "repo", slug: "x", label: "Build finished: complete", go: false, build: { status: "closed", outcome: "complete", gate_at: null } }] };
  assert.deepEqual(diffBoards(prev, next), [{ title: "x: build closed", body: "Outcome: complete" }]);
  const ready = { rows: [{ scope: "repo", slug: "y", label: "Ready to build", go: true, next: "/spec-workflow:spec-ralph p" }] };
  assert.deepEqual(diffBoards({ rows: [{ scope: "repo", slug: "y", label: "Review in progress", go: true }] }, ready), [{ title: "y: Ready to build", body: "Next: /spec-workflow:spec-ralph p" }]);
});
