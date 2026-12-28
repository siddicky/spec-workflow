// One metered model call. Every call runs through the same isolated launcher as the main study, with its raw capture
// kept in its own directory; usage is read from that capture and from nothing the agent can write.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sh } from "../arms.mjs";
import { callsOf } from "../episode.mjs";

const WRAPPER = fileURLToPath(new URL("../claude-isolated.sh", import.meta.url));

export async function callModel({ role, prompt, cwd, cfg, meter, env, capture, effort, readOnly }) {
  const seq = String(meter.calls.length + 1).padStart(2, "0"), calls = path.join(capture, `${seq}-${role}`);
  fs.mkdirSync(calls, { recursive: true });
  const denied = ["Bash(git push:*)", "Bash(gh:*)", ...(readOnly ? ["Edit", "Write"] : [])].join(",");
  const flags = ["-p", "--output-format", "json", "--model", cfg.model, "--effort", effort, "--permission-mode", "bypassPermissions", "--disallowed-tools", `'${denied}'`].join(" ");
  const r = await sh(`${JSON.stringify(WRAPPER)} ${flags}`, { cwd, env: { ...env, SFB_CALLS: calls, SFB_CALL_USD: meter.cap().toFixed(4) }, timeoutMs: cfg.call_timeout_sec * 1000, input: prompt });
  let answer = null;
  try { answer = JSON.parse(r.out); } catch {}
  const row = callsOf(calls)[0];
  if (row) meter.record(role, { cost_usd: row.cost_usd, input_tokens: row.input_tokens, output_tokens: row.output_tokens, elapsed_sec: row.elapsed_sec, is_error: row.is_error });
  else meter.unknown(role);
  return { text: String(answer?.result ?? ""), error: !answer || answer.is_error === true, note: r.code === 0 ? null : `cli exit ${r.code}: ${r.err.slice(-300)}` };
}
