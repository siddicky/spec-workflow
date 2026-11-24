// The review lane's hand-in channel (the tracker's `--lane` server, MCP name spec-lane) for CLIs without a per-run MCP
// flag. The tracker writes the lane's config and an mcp.json (SPEC_LANE_CONFIG names the config); Claude and Codex get
// both on their command line from the tracker. Grok and Muse read servers from their user config, so spec-lane is
// registered there once, without a lane identity: the server reads SPEC_LANE_CONFIG from the environment the CLI
// passes it (Muse forwards it by name; Grok passes its own environment) and exposes no tools when it is unset.
// Registration is idempotent and printed on stderr. Allowlisted integrations must already be configured in that CLI;
// the ones that are not are reported.
import fs from "node:fs";
import { spawnSync } from "node:child_process";

export const LANE_SERVER = "spec-lane";

export function laneConfig(env = process.env) {
  if (!env.SPEC_LANE_CONFIG) return null;
  try {
    const cfg = JSON.parse(fs.readFileSync(env.SPEC_LANE_CONFIG, "utf8"));
    const mcp = JSON.parse(fs.readFileSync(cfg.mcp_config, "utf8"));
    return { ...cfg, server: mcp.mcpServers?.[LANE_SERVER] ?? null };
  } catch {
    return null;
  }
}

const run = (bin, args) => spawnSync(bin, args, { encoding: "utf8", timeout: 15000 });

function ensure(label, bin, { list, add, remove }, log) {
  const cfg = laneConfig();
  if (!cfg?.server) return null;
  const listed = run(bin, list);
  const text = `${listed.stdout ?? ""}`;
  const serverPath = cfg.server.args[0];
  if (!(text.includes(LANE_SERVER) && text.includes(serverPath))) {
    if (text.includes(LANE_SERVER)) run(bin, remove);
    const r = run(bin, add(cfg.server));
    log(r.status === 0
      ? `${label}: registered MCP server ${LANE_SERVER} (${serverPath} --lane) in your user config\n`
      : `${label}: could not register MCP server ${LANE_SERVER} (${(r.stderr || r.stdout || "").trim().slice(0, 300)}); the lane hands in through its output instead\n`);
  }
  const missing = (cfg.servers ?? []).map((s) => s.name).filter((n) => !text.includes(n));
  if (missing.length) log(`${label}: allowlisted integrations not configured for this CLI, so this lane runs without them: ${missing.join(", ")}\n`);
  return cfg;
}

export function ensureGrokLaneServer(bin, log = (s) => process.stderr.write(s)) {
  return ensure("grok-companion", bin, {
    list: ["mcp", "list", "--json"],
    remove: ["mcp", "remove", LANE_SERVER],
    add: (s) => ["mcp", "add", "--scope", "user", LANE_SERVER, s.command, "--", ...s.args],
  }, log);
}

export function ensureMuseLaneServer(bin, log = (s) => process.stderr.write(s)) {
  return ensure("muse-companion", bin, {
    list: ["mcp", "list", "--json"],
    remove: ["mcp", "remove", LANE_SERVER, "--user"],
    add: (s) => ["mcp", "add", LANE_SERVER, "--env-var", "SPEC_LANE_CONFIG", "--user", "--", s.command, ...s.args],
  }, log);
}
