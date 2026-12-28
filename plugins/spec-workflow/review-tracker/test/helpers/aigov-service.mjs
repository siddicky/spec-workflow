// Starts a real aigov_audit binary (AIGov Core, a separate program talked to over HTTP only) with a file ledger in the
// dev environment. AIGOV_AUDIT_BIN: the binary. AIGOV_POLICY_DIR: the directory holding its policy.dev.json.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

export async function startAigov({ bin = process.env.AIGOV_AUDIT_BIN, policyDir = process.env.AIGOV_POLICY_DIR, dir }) {
  if (!bin || !policyDir) throw new Error("set AIGOV_AUDIT_BIN to the aigov_audit binary and AIGOV_POLICY_DIR to the folder with its policy.dev.json");
  const key = crypto.randomBytes(24).toString("base64url");
  const ledger = path.join(dir, "ledger");
  fs.mkdirSync(ledger, { recursive: true });
  const child = spawn(bin, [], {
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, AIGOV_LEDGER_DIR: ledger, AIGOV_API_KEYS: key, AIGOV_API_KEYS_JSON: JSON.stringify({ [key]: "specflow-study" }), AIGOV_ENVIRONMENT: "dev", AIGOV_POLICY_DIR: policyDir, AIGOV_BIND: "127.0.0.1:0" },
  });
  let log = "";
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`aigov_audit did not start: ${log.slice(-2000)}`)), 30000);
    const read = (d) => {
      log += d;
      const m = log.match(/aigov listening on (http:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`aigov_audit exited ${code}: ${log.slice(-2000)}`)); });
  });
  const get = async (route) => (await fetch(`${url}${route}`, { headers: { authorization: `Bearer ${key}` } })).json();
  const stop = () => new Promise((resolve) => { if (child.exitCode !== null) return resolve(); child.on("close", resolve); child.kill("SIGTERM"); });
  return { url, key, get, stop, env: { REVIEW_TRACKER_AIGOV_URL: url, REVIEW_TRACKER_AIGOV_API_KEY: key } };
}
