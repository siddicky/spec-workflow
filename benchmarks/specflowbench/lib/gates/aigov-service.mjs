// One AIGov Core service per runner: the built binary (AIGOV_AUDIT_BIN, AIGOV_POLICY_DIR), started with the tracker
// tests' helper and spoken to over HTTP only.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "../scenario.mjs";

const HELPER = fileURLToPath(new URL("../../../../plugins/spec-workflow/review-tracker/test/helpers/aigov-service.mjs", import.meta.url));

export function serviceFiles() {
  const bin = process.env.AIGOV_AUDIT_BIN, dir = process.env.AIGOV_POLICY_DIR;
  if (!bin || !dir || !fs.existsSync(bin)) throw new Error("the AIGov arms need AIGOV_AUDIT_BIN (the built aigov_audit) and AIGOV_POLICY_DIR (the folder with policy.dev.json)");
  return { binary_sha256: sha256(fs.readFileSync(bin)), policy_sha256: sha256(fs.readFileSync(path.join(dir, "policy.dev.json"))) };
}

// -> { env, stop }. `dir` holds the ledger and must be hidden from the agents.
export async function startService(dir) {
  const { startAigov } = await import(HELPER);
  fs.mkdirSync(dir, { recursive: true });
  const s = await startAigov({ dir });
  return { env: { SIGNOFF_AIGOV_URL: s.url, SIGNOFF_AIGOV_API_KEY: s.key }, stop: s.stop };
}
