// Recorded runs for the replay test: scenarios played on a tracker of any version, with every call written down as a
// Claude Code or Codex session file. As a command it plays them on another checkout's server:
//   node replay-corpus.mjs <dir of that review-tracker> <root> <vNN>      (REVIEW_TRACKER_STATE_DIR etc. set by the caller)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, v); };
const sha = (v) => crypto.createHash("sha256").update(v).digest("hex");

// tools that note every call and its answer
export function recorder(tools) {
  const rows = [];
  let last = 0;
  const stamp = () => { last = Math.max(Date.now(), last); return new Date(last).toISOString(); };
  const wrapped = new Proxy(tools, { get: (t, name) => (typeof t[name]?.run !== "function" ? t[name] : { ...t[name], run: async (args) => {
    const row = { id: `call_${rows.length}_${crypto.randomUUID().slice(0, 8)}`, tool: name, args: structuredClone(args), at: stamp() };
    rows.push(row);
    try {
      const v = await t[name].run(args);
      Object.assign(row, { text: JSON.stringify(v), done: stamp() });
      if (/^assign_/.test(name)) await new Promise((r) => setTimeout(r, 15)); // file times lag the clock by a tick: an output written at once would predate its assignment
      return v;
    }
    catch (err) { Object.assign(row, { text: err.message, error: true, done: stamp() }); throw err; }
  } }) });
  const write_ = (file, content) => { write(file, content); rows.push({ id: `write_${rows.length}`, write: file, content, at: stamp() }); };
  return { tools: wrapped, rows, write: write_ };
}
export const claudeSession = (rows) => rows.flatMap((r) => (r.write
  ? [{ type: "assistant", timestamp: r.at, message: { role: "assistant", content: [{ type: "tool_use", id: r.id, name: "Write", input: { file_path: r.write, content: r.content } }] } }]
  : [{ type: "assistant", timestamp: r.at, message: { role: "assistant", content: [{ type: "text", text: "next step" }, { type: "tool_use", id: r.id, name: `mcp__plugin_spec-workflow_review-tracker__${r.tool}`, input: r.args }] } },
    { type: "user", timestamp: r.done, message: { role: "user", content: [{ type: "tool_result", tool_use_id: r.id, content: [{ type: "text", text: r.text }], ...(r.error ? { is_error: true } : {}) }] } }])).map((x) => JSON.stringify(x)).join("\n") + "\n";
export const codexSession = (rows) => rows.filter((r) => !r.write).flatMap((r) => [
  { timestamp: r.at, type: "response_item", payload: { type: "function_call", name: r.tool, namespace: "mcp__review-tracker__", arguments: JSON.stringify(r.args), call_id: r.id } },
  { timestamp: r.done, type: "event_msg", payload: { type: "mcp_tool_call_end", call_id: r.id, invocation: { server: "review-tracker", tool: r.tool, arguments: r.args }, result: { Ok: { content: [{ type: "text", text: r.text }], isError: Boolean(r.error) } } } },
  { timestamp: r.done, type: "response_item", payload: { type: "function_call_output", call_id: r.id, output: r.text } },
]).map((x) => JSON.stringify(x)).join("\n") + "\n";

// A plan review with two lanes: one finding adopted, fixed and attested in cycle 2, then closed on an OPEN gate. One call is
// refused on the way. The plan is SECRET_PLAN so a test can look for it in a redacted report.
export async function playReview(rec, base, { old = false, contract = !old } = {}) {
  const call = (name, args) => rec.tools[name].run(args);
  fs.mkdirSync(base, { recursive: true });
  const plan = path.join(base, "SECRET_PLAN.md");
  const text = ["# plan\n\nstep one of the secret plan\n", "# plan\n\nstep one of the secret plan, fixed\n"];
  rec.write(plan, text[0]);
  const diff = contract ? { artifact_path: plan } : {};
  const run = await call("create_run", { name: "SECRET_NAME", mode: "adversary", gate_rule: "consensus", lanes: ["claude", { lane: "codex-blind", role: "discover" }], base_dir: base, snapshot: sha(text[0]), cycle_cap: 3, ...diff });
  const id = run.run_id;
  const report = (snap, findings) => `${contract ? `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: snap, findings })}\n` : "review text\n"}VERDICT: ${findings.length ? `FIX-FIRST (${findings.length} must-fix)` : "SHIP"}\n`;
  const turn = async (lane, snap, findings) => {
    const prompt = path.join(base, "prompts", `${lane}-${snap.slice(0, 6)}.md`);
    rec.write(prompt, `review the plan as ${lane}\n`);
    const a = await call("assign_task", { run_id: id, lane, prompt_file: prompt });
    write(a.output_file, report(snap, findings));
    await call("record_result", { run_id: id, lane, exit_code: 0 });
  };
  const claim = { scope_kind: "requirement", scope_ref: "AC-1", trigger: "routine input", consequence: "wrong output", evidence: "SECRET_PLAN.md:3" };
  await turn("claude", sha(text[0]), [{ local_id: "A", severity: "MAJOR", realism: "EXPECTED", description: "SECRET_DEFECT", fix: "fix it", ...claim }]);
  await turn("codex-blind", sha(text[0]), []);
  const f = await call("ledger_add", { run_id: id, lane: "claude", severity: "MAJOR", description: "SECRET_DEFECT", ref: "SECRET_PLAN.md:3", ...(contract ? claim : {}) });
  if (contract) await call("reconcile_review", { run_id: id, lane: "claude", resolutions: [{ local_id: "A", disposition: "new", finding_id: f.id, evidence: "read it" }] });
  await call("gate_status", { run_id: id });
  await call("adjudicate", { run_id: id, finding_id: "F-999", disposition: "ADOPTED" }).catch(() => {});
  await call("adjudicate", { run_id: id, finding_id: f.id, disposition: "ADOPTED", note: "fixed in the next revision", cycle_fixed: 2, ...(contract ? { evidence: "SECRET_PLAN.md:3" } : {}) });
  rec.write(plan, text[1]);
  await call("next_cycle", { run_id: id, snapshot: sha(text[1]), ...diff });
  await turn("claude", sha(text[1]), []);
  await turn("codex-blind", sha(text[1]), []);
  await call("attest", { run_id: id, lane: "claude", attestations: [{ finding_id: f.id, stance: "FIXED", evidence: "read the new revision", snapshot: sha(text[1]) }] });
  const gate = await call("gate_status", { run_id: id, snapshot: sha(text[1]), ...diff });
  const closed = await call("close_run", { run_id: id, reason: "gate OPEN", ...(gate.gate === "OPEN" ? {} : { force: true }) });
  return { run_id: id, gate: gate.gate, reasons: gate.reasons, base, closed };
}

// An implementation run of a server before containers were asked for: one task through lane, attestation, merge and gate
export async function playOldBuild(rec, root) {
  const call = (name, args) => rec.tools[name].run(args);
  const repo = path.join(root, "old-repo");
  const git = (...a) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  write(path.join(repo, "README.md"), "x\n");
  git("init", "-q", "-b", "main"); git("config", "user.email", "t@localhost"); git("config", "user.name", "t"); git("add", "-A"); git("commit", "-qm", "init");
  const plan = path.join(root, "old.plan.md");
  write(plan, "# toy plan\n> Status: APPROVED by user\n\n## Steps\n\n1. **Write add.** Create add.txt.\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | `test -f add.txt` |\n");
  const exec = path.join(root, "exec.sh");
  write(exec, "#!/bin/sh\necho done > add.txt\ngit add add.txt\ngit -c commit.gpgsign=false commit -qm add\n");
  fs.chmodSync(exec, 0o755);
  const sh = (command) => execFileSync("/bin/sh", ["-c", command], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: exec } });
  const run = await call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH });
  const id = run.run_id;
  await call("route_wave", { run_id: id, candidates: [{ task_id: "T-1" }] });
  const lane = await call("assign_lane_iteration", { run_id: id, task_id: "T-1" });
  sh(lane.command);
  await call("record_lane_iteration", { run_id: id, lane_id: lane.lane_id });
  const at = await call("assign_lane_attest", { run_id: id, lane_id: lane.lane_id });
  write(at.output_file, "ATTEST T-1: FIXED — read the diff\n");
  await call("record_lane_attest", { run_id: id, lane_id: lane.lane_id });
  const m = await call("assign_wave_merge", { run_id: id });
  sh(m.command);
  await call("record_wave_merge", { run_id: id });
  const g = await call("open_wave_gate", { run_id: id });
  for (const l of g.gate_lanes ?? []) {
    const prompt = path.join(root, `gate-${l.lane}.md`);
    write(prompt, (l.prompt_skeleton ?? "review it\n").replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
    const a = await call("assign_task", { run_id: g.gate_run_id, lane: l.lane, prompt_file: prompt });
    write(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: g.snapshot, findings: [] })}\nVERDICT: SHIP\n`);
    await call("record_result", { run_id: g.gate_run_id, lane: l.lane, exit_code: 0 });
  }
  const gate = await call("record_wave_gate", { run_id: id });
  await call("close_impl_run", { run_id: id, outcome: "complete" });
  return { run_id: id, gate_run_id: g.gate_run_id, repo, gate: gate.status ?? gate.gate };
}

// the tools of a server process, over the protocol a session uses (old servers export nothing)
function overStdio(server) {
  const child = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "inherit"], env: process.env });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on("line", (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  let n = 0;
  const ask = (method, params) => new Promise((done) => { const id = ++n; waiting.set(id, done); child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); });
  const ready = ask("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "corpus", version: "0" } });
  return new Proxy({}, { get: (_, name) => ({ run: async (args) => {
    await ready;
    const m = await ask("tools/call", { name, arguments: args });
    const text = m.error?.message ?? m.result.content[0].text;
    if (m.error || m.result.isError) throw new Error(text);
    return JSON.parse(text);
  } }) });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , tracker, root, name] = process.argv;
  const tools = overStdio(path.join(tracker, "server", "review-tracker.mjs"));
  const rec = recorder(tools);
  const out = {};
  for (const [k, play] of [["review", () => playReview(rec, path.join(root, "SECRET_REPO"), { old: true, contract: process.argv[5] === "contract" })], ["build", () => playOldBuild(rec, root)]]) try { out[k] = await play(); } catch (err) { out[k] = { failed: err.stack }; }
  write(path.join(process.env.SESSIONS, `${name}.jsonl`), claudeSession(rec.rows));
  console.log(`\nRESULT ${JSON.stringify(out)}`);
  process.exit(0);
}
