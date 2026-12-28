// Adapter for study/receipts (SIGNOFF_RECEIPTS=cli). One receipt per required-test command.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const CLI = process.env.SIGNOFF_RECEIPT_CLI || fileURLToPath(new URL("../../../../study/receipts/receipt.mjs", import.meta.url));

export function createReceipts({ scratch }) {
  const dir = path.join(scratch, "receipts");
  fs.mkdirSync(dir, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const key = path.join(dir, "key.pem"), pub = path.join(dir, "key.pub");
  fs.writeFileSync(key, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  fs.writeFileSync(pub, publicKey.export({ type: "spki", format: "pem" }));
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 600000 });
  let n = 0;
  return {
    name: "receipts-cli",
    async record({ repo, commit, commands }) {
      let passed = true, output = "";
      const parts = commands.map((c) => {
        const out = path.join(dir, `r${++n}.json`), r = run(["make", "--repo", repo, "--commit", commit, "--out", out, "--key", key, "--", "sh", "-c", c]);
        if (r.status !== 0 && r.status !== 3) throw new Error(`receipt make failed: ${r.stderr}`);
        passed &&= r.status === 0; output += r.stderr;
        return { out, cmd: c };
      });
      return { commit, passed, output, parts };
    },
    holds(receipt, { repo, commit }) {
      for (const p of receipt.parts) {
        const r = run(["check", "--repo", repo, "--commit", commit, "--pubkey", pub, p.out, "--", "sh", "-c", p.cmd]);
        if (r.status !== 0 && r.status !== 3) return { valid: false, reason: (r.stderr || r.stdout).slice(0, 300) };
      }
      return { valid: true, reason: "receipt check accepted" };
    },
  };
}
