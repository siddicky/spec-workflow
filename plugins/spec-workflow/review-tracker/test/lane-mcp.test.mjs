// lane_mcp_servers: a run's integrations allowlist reaches each review lane's CLI with the lane's hand-in server.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-lanemcp-"));
Object.assign(process.env, {
  REVIEW_TRACKER_STATE_DIR: path.join(root, "state"), REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_REX: "0",
  REVIEW_TRACKER_NO_FSYNC: "1", REVIEW_TRACKER_COMPANION_ROOT: path.join(TD, "../companions"), REVIEW_TRACKER_CODEX_MCP_LIST: "0",
});
const { tools } = await import("../server/review-tracker.mjs");

const servers = {
  linear: { command: "npx", args: ["-y", "linear-mcp"], deny_tools: ["create_issue"] },
  sentry: { command: "sentry-mcp", roles: ["verify"] },
};

function run(name, lanes, extra = {}) {
  const base = path.join(root, name);
  fs.mkdirSync(base, { recursive: true });
  const r = tools.create_run.run({ name, lanes, base_dir: base, ...extra });
  fs.writeFileSync(path.join(base, "p.md"), "x\n");
  return { ...r, prompt: path.join(base, "p.md") };
}

test("the tracker's own servers are refused in the allowlist", () => {
  assert.throws(() => run("bad", ["claude"], { lane_mcp_servers: { "review-tracker": { command: "x" } } }), /tracker's own server/);
});

test("claude lanes: strict MCP config with the allowed servers, spec-lane, and the denied tools", () => {
  const r = run("claude", [{ lane: "claude", role: "discover" }], { lane_mcp_servers: servers });
  const a = tools.assign_task.run({ run_id: r.run_id, lane: "claude", prompt_file: r.prompt });
  const mcp = JSON.parse(fs.readFileSync(JSON.parse(fs.readFileSync(a.lane_config, "utf8")).mcp_config, "utf8"));
  assert.deepEqual(Object.keys(mcp.mcpServers).sort(), ["linear", "spec-lane"], "sentry is limited to verify lanes");
  assert.equal(mcp.mcpServers["spec-lane"].env.SPEC_LANE_CONFIG, a.lane_config);
  assert.match(a.command, /'--strict-mcp-config'/);
  assert.match(a.command, /mcp__linear__create_issue/);
  assert.match(a.command, /mcp__plugin_spec-workflow_review-tracker/);
});

test("codex lanes: mcp_servers overrides, disabled tools", () => {
  const r = run("codex", [{ lane: "codex", role: "verify" }], { lane_mcp_servers: servers });
  const a = tools.assign_task.run({ run_id: r.run_id, lane: "codex", prompt_file: r.prompt });
  assert.match(a.command, /'mcp_servers\.spec-lane\.command="[^']+"'/);
  assert.match(a.command, /'mcp_servers\.spec-lane\.env=\{ SPEC_LANE_CONFIG = "[^']+" \}'/);
  assert.match(a.command, /'mcp_servers\.linear\.disabled_tools=\["create_issue"\]'/);
  assert.match(a.command, /'mcp_servers\.sentry\.command="sentry-mcp"'/);
});

test("the skeleton names the stance's integrations and keeps discover lanes blind", () => {
  const r = run("skel", [{ lane: "claude", role: "discover" }, { lane: "codex", role: "verify" }], { lane_mcp_servers: servers });
  const d = tools.assign_task.run({ run_id: r.run_id, lane: "claude", prompt_file: r.prompt }).prompt_skeleton;
  const p2 = path.join(path.dirname(r.prompt), "p2.md");
  fs.writeFileSync(p2, "x\n");
  const v = tools.assign_task.run({ run_id: r.run_id, lane: "codex", prompt_file: p2 }).prompt_skeleton;
  assert.match(d, /these integrations: linear\./);
  assert.match(v, /these integrations: linear, sentry\./);
  assert.match(d, /You are blind on purpose/);
  assert.doesNotMatch(v, /You are blind on purpose/);
  assert.match(v, /call the `submit_review` tool/);
});

test("a run without an allowlist still gives every lane its hand-in server", () => {
  const r = run("plain", ["claude"]);
  const a = tools.assign_task.run({ run_id: r.run_id, lane: "claude", prompt_file: r.prompt });
  const mcp = JSON.parse(fs.readFileSync(JSON.parse(fs.readFileSync(a.lane_config, "utf8")).mcp_config, "utf8"));
  assert.deepEqual(Object.keys(mcp.mcpServers), ["spec-lane"]);
});
