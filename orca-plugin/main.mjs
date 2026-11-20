// spec-workflow for Orca: the worker. Reads the pipeline's state files for the focused workspace, answers the
// panel, keeps the status bar current and notifies when a gate is recorded, a build closes or a stage needs a go-ahead.
// It never writes a state file and never calls the review-tracker MCP server; the one thing it does outside reading
// is send the next command to a Claude agent when the operator presses the panel's button.
import fs from "node:fs";
import path from "node:path";
import { readBoard, readRun, signature, watchTargets } from "./lib/read-state.mjs";
import { diffBoards, pickStatus, chooseAgent, commandFor } from "./lib/worker-logic.mjs";

const POLL_MS = 2000;
const DEBOUNCE_MS = 250;
const STATUS_ID = "pipeline";
let cleanup = null;

export default function activate(orca) {
  let focus = null; // {workspaceId, path, name, branch}
  let lastSig = null;
  let lastBoard = null;
  let watchers = [];
  let debounce = null;
  let stopped = false;

  const log = (m) => orca.log(m);

  async function resolveFocus() {
    const ctx = await orca.host.call("workspace.readContext");
    if (!ctx) return null;
    const { workspaces } = await orca.host.call("workspace.list");
    const local = workspaces.filter((w) => !w.hostId || w.hostId === "local");
    const pool = local.length ? local : workspaces;
    const byName = pool.filter((w) => w.name === ctx.displayName);
    const hit =
      byName.find((w) => w.branch === ctx.branch) ??
      (byName.length === 1 ? byName[0] : null) ??
      (pool.filter((w) => w.branch === ctx.branch).length === 1 ? pool.find((w) => w.branch === ctx.branch) : null);
    if (!hit) return { unresolved: true, displayName: ctx.displayName, branch: ctx.branch };
    return { workspaceId: hit.id, path: hit.path, name: hit.name, branch: hit.branch };
  }

  function unwatch() {
    for (const w of watchers) {
      try {
        w.close();
      } catch {}
    }
    watchers = [];
  }

  // fs.watch on the directories that hold the state files (trackers are replaced by rename, so watch the parent);
  // the 2 s poll of their mtimes is the fallback when a watch is not possible or misses an event.
  function rewatch() {
    unwatch();
    if (!focus?.path) return;
    const { dirs, files } = watchTargets(focus.path);
    const parents = new Set([...dirs, ...files.map((f) => path.dirname(f))]);
    for (const d of parents) {
      try {
        if (!fs.existsSync(d)) continue;
        const w = fs.watch(d, { persistent: false }, () => schedule());
        w.on("error", () => {});
        watchers.push(w);
      } catch {}
    }
  }

  function schedule() {
    clearTimeout(debounce);
    debounce = setTimeout(() => void tick(false), DEBOUNCE_MS);
  }

  function board() {
    if (!focus) return { focus: null, board: null, reason: "No workspace is focused in Orca." };
    if (focus.unresolved) return { focus, board: null, reason: `Could not find the path of workspace "${focus.displayName}".` };
    try {
      return { focus, board: readBoard(focus.path) };
    } catch (err) {
      return { focus, board: null, reason: `Could not read the pipeline state: ${err.message}` };
    }
  }

  async function updateStatus(b) {
    if (!orca.host.has("statusBar.update")) return;
    const s = pickStatus(b?.board ?? null);
    try {
      await orca.host.call("statusBar.update", { id: STATUS_ID, ...s });
    } catch (err) {
      log(`statusBar.update: ${err.code ?? ""} ${err.message}`);
    }
  }

  async function notify(events) {
    for (const e of events.slice(0, 3)) {
      try {
        await orca.host.call("notifications.show", e);
      } catch (err) {
        log(`notifications.show: ${err.code ?? ""} ${err.message}`);
      }
    }
  }

  // force: refresh even if no file changed (focus change, explicit refresh).
  async function tick(force) {
    if (stopped || !focus?.path) return;
    let sig;
    try {
      sig = signature(focus.path);
    } catch {
      sig = null;
    }
    if (!force && sig === lastSig) return;
    const targetsChanged = lastSig != null && sig != null && sig.split("|").length !== lastSig.split("|").length;
    lastSig = sig;
    const b = board();
    const events = lastBoard?.board && b.board && lastBoard.board.root === b.board.root ? diffBoards(lastBoard.board, b.board) : [];
    lastBoard = b;
    orca.panels.post("board.changed", b);
    await updateStatus(b);
    if (events.length) await notify(events);
    if (targetsChanged) rewatch();
  }

  async function refocus() {
    try {
      focus = await resolveFocus();
    } catch (err) {
      log(`resolve focus: ${err.code ?? ""} ${err.message}`);
      focus = null;
    }
    lastSig = null;
    lastBoard = null; // a new root starts a new baseline: no notifications for what was already there
    rewatch();
    if (focus?.path) await tick(true);
    else {
      const b = board();
      orca.panels.post("board.changed", b);
      await updateStatus(b);
    }
  }

  // The worker starts on a panel's first request, so a handler can run before the first focus is known: each one
  // waits for it (and asks again if there was none).
  let ready = null;
  const ensureFocus = async () => {
    await ready;
    if (!focus?.path) await refocus();
  };

  const poll = setInterval(() => void tick(false), POLL_MS);

  orca.events.on("workspace.changed", () => {
    ready = refocus();
  });
  orca.events.on("agent.status.changed", () => void tick(false));

  orca.commands.register("specWorkflow.refresh", async () => {
    await refocus();
    const rows = lastBoard?.board?.rows ?? [];
    return rows.length ? rows.map((r) => `${r.slug}: ${r.label}`).join("\n") : lastBoard?.reason ?? "No specs in this project.";
  });

  orca.panels.handle("board.get", async () => {
    await ensureFocus();
    // Fresh on every ask (the Refresh button); the notification baseline stays with tick().
    return board();
  });

  orca.panels.handle("run.get", async (input) => {
    await ensureFocus();
    if (!focus?.path) throw Object.assign(new Error("No workspace is focused."), { code: "unavailable" });
    const { slug, scope, kind } = input ?? {};
    if (typeof slug !== "string" || !["repo", "workspace"].includes(scope) || !["review", "build", "issues"].includes(kind)) {
      throw Object.assign(new Error("run.get needs {slug, scope: repo|workspace, kind: review|build|issues}"), { code: "invalid_params" });
    }
    return readRun(focus.path, { slug, scope, kind });
  });

  // The operator's go-ahead: send the command to an idle Claude agent in the focused workspace, or start one.
  orca.panels.handle("action.run", async (input) => {
    await ensureFocus();
    if (!focus?.path) throw Object.assign(new Error("No workspace is focused."), { code: "unavailable" });
    const { slug, scope, confirmed } = input ?? {};
    const b = readBoard(focus.path);
    const row = b.rows.find((r) => r.slug === slug && r.scope === scope);
    if (!row) throw Object.assign(new Error(`No spec "${slug}" in this project.`), { code: "invalid_params" });
    if (!row.go) throw Object.assign(new Error(`${slug}: nothing to start (${row.label}).`), { code: "conflict" });
    if (row.paid && confirmed !== true) throw Object.assign(new Error(`${slug}: the next stage makes paid lane calls; confirm first.`), { code: "conflict" });
    const command = commandFor(row);
    const { agents } = await orca.host.call("agents.list");
    const agent = chooseAgent(agents);
    if (agent) {
      const r = await orca.host.call("terminal.sendText", { terminalId: agent.terminalId, text: command, enter: true });
      if (r.accepted) return { via: "terminal", terminalId: agent.terminalId, command };
      log(`terminal.sendText refused for ${agent.terminalId}; launching a new agent`);
    }
    const r = await orca.host.call("agent.launch", { workspaceId: focus.workspaceId, agent: "claude", prompt: command });
    return { via: "launch", terminalId: r.terminalId, command };
  });

  cleanup = () => {
    stopped = true;
    clearInterval(poll);
    clearTimeout(debounce);
    unwatch();
  };

  ready = refocus();
}

export function deactivate() {
  cleanup?.();
  cleanup = null;
}
