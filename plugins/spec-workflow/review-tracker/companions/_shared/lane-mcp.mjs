// The review lane's hand-in channel (the tracker's `--lane` server, MCP name spec-lane) for CLIs without a per-run MCP
// flag. The tracker writes the lane's config and an mcp.json (SPEC_LANE_CONFIG names the config); Claude and Codex get
// both on their command line from the tracker. Grok and Muse read servers from their user config, so spec-lane is
// registered there once, without a lane identity: the server reads SPEC_LANE_CONFIG from the environment the CLI
// passes it (Muse forwards it by name; Grok passes its own environment) and exposes no tools when it is unset.
// Registration is idempotent and printed on stderr. Allowlisted integrations must already be configured in that CLI;
// the ones that are not are reported.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

// Fingerprint the CLI's user config directory (dir mtime + top-level config file mtime/size) so we can
// skip spawning `mcp list --json` when neither the server path nor the CLI's user config has changed.
function configSignature(configDirs) {
  const parts = [];
  for (const dir of configDirs) {
    if (!dir) continue;
    try {
      const st = fs.statSync(dir);
      parts.push(`${dir}:${st.mtimeMs}`);
      if (st.isDirectory()) {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!e.isFile() || !/\.(?:json|toml|ya?ml)$/i.test(e.name)) continue;
          try {
            const fst = fs.statSync(path.join(dir, e.name));
            parts.push(`${dir}/${e.name}:${fst.mtimeMs}:${fst.size}`);
          } catch {}
        }
      }
    } catch {
      parts.push(`${dir}:missing`);
    }
  }
  return parts.sort().join("|");
}

function readStamp(file) {
  if (!file) return null;
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    return j && typeof j === "object" ? j : null;
  } catch {
    return null;
  }
}

function writeStamp(file, data) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {}
}

function ensure(label, bin, { list, add, remove, stampFile, configDirs }, log, env = process.env) {
  const cfg = laneConfig(env);
  if (!cfg?.server) return null;
  const serverPath = cfg.server.args[0];
  const sig = configSignature(configDirs);
  const stamp = readStamp(stampFile);
  let text = null;
  if (
    stamp &&
    stamp.verified === true &&
    stamp.bin === bin &&
    stamp.serverPath === serverPath &&
    stamp.configSig === sig &&
    typeof stamp.listedText === "string"
  ) {
    text = stamp.listedText;
  } else {
    const listed = run(bin, list);
    text = `${listed.stdout ?? ""}`;
    let verified = listed.status === 0 && !listed.error && text.includes(LANE_SERVER) && text.includes(serverPath);
    if (!verified) {
      if (text.includes(LANE_SERVER)) run(bin, remove);
      const r = run(bin, add(cfg.server));
      if (r.status === 0) {
        verified = true;
        log(`${label}: registered MCP server ${LANE_SERVER} (${serverPath} --lane) in your user config\n`);
      } else {
        log(`${label}: could not register MCP server ${LANE_SERVER} (${(r.stderr || r.stdout || "").trim().slice(0, 300)}); the lane hands in through its output instead\n`);
      }
    }
    if (verified) {
      // Re-stat configDirs after potential `add` so the recorded signature matches the post-add state.
      const postSig = configSignature(configDirs);
      writeStamp(stampFile, {
        verified: true,
        bin,
        serverPath,
        configSig: postSig,
        listedText: text.slice(0, 65536),
      });
    }
  }
  const missing = (cfg.servers ?? []).map((s) => s.name).filter((n) => !text.includes(n));
  if (missing.length) log(`${label}: allowlisted integrations not configured for this CLI, so this lane runs without them: ${missing.join(", ")}\n`);
  return cfg;
}

export function ensureGrokLaneServer(bin, log = (s) => process.stderr.write(s), env = process.env) {
  const grokHome = env.GROK_HOME || path.join(os.homedir(), ".grok");
  const stateDir = env.GROK_PLUGIN_STATE_DIR || path.join(os.homedir(), ".local", "state", "grok-zcode-plugin");
  return ensure("grok-companion", bin, {
    list: ["mcp", "list", "--json"],
    remove: ["mcp", "remove", LANE_SERVER],
    add: (s) => ["mcp", "add", "--scope", "user", LANE_SERVER, s.command, "--", ...s.args],
    stampFile: path.join(stateDir, "lane-mcp-stamp.json"),
    configDirs: [grokHome],
  }, log, env);
}

export function ensureMuseLaneServer(bin, log = (s) => process.stderr.write(s), env = process.env) {
  const museConfig = env.MUSE_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "muse");
  const stateDir = env.MUSE_PLUGIN_STATE_DIR || path.join(os.homedir(), ".local", "state", "muse-zcode-plugin");
  return ensure("muse-companion", bin, {
    list: ["mcp", "list", "--json"],
    remove: ["mcp", "remove", LANE_SERVER, "--user"],
    add: (s) => ["mcp", "add", LANE_SERVER, "--env-var", "SPEC_LANE_CONFIG", "--user", "--", s.command, ...s.args],
    stampFile: path.join(stateDir, "lane-mcp-stamp.json"),
    configDirs: [museConfig],
  }, log, env);
}

export function ensureAgyLaneServer(bin, log = (s) => process.stderr.write(s), env = process.env) {
  const agyConfig = env.AGY_CONFIG_DIR || path.join(os.homedir(), ".gemini", "config");
  const stateDir = env.AGY_PLUGIN_STATE_DIR || path.join(os.homedir(), ".local", "state", "agy-zcode-plugin");
  return ensure("agy-companion", bin, {
    list: ["mcp", "list"],
    remove: ["mcp", "remove", LANE_SERVER],
    add: (s) => ["mcp", "add", LANE_SERVER, "--", s.command, ...s.args],
    stampFile: path.join(stateDir, "lane-mcp-stamp.json"),
    configDirs: [agyConfig],
  }, log, env);
}
