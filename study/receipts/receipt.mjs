#!/usr/bin/env node
// receipt make|check|keygen
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { makeReceipt } from "./lib/make.mjs";
import { checkReceipt } from "./lib/check.mjs";

const USAGE = `usage:
  receipt keygen --out DIR
  receipt make  --repo R --commit C [--out FILE] [--cwd DIR] [--env NAME]... [--deps REL=SRC]...
                [--workdir DIR] [--timeout SEC] [--key FILE] -- <cmd...>
  receipt check --repo R --commit D [--pubkey FILE] [--deps REL=SRC]... [--env NAME]... RECEIPT [-- <cmd...>]
keys: RECEIPT_KEY | RECEIPT_KEY_FILE (make), RECEIPT_PUBKEY | RECEIPT_PUBKEY_FILE (check)
exit: check 0 = valid and the recorded run passed, 3 = valid but it failed, 1 = invalid, 2 = usage or error`;

function parse(argv) {
  const o = { env: [], deps: [], _: [] };
  const dash = argv.indexOf("--");
  const head = dash < 0 ? argv : argv.slice(0, dash);
  o.cmd = dash < 0 ? null : argv.slice(dash + 1);
  const single = ["repo", "commit", "out", "cwd", "workdir", "timeout", "key", "pubkey"];
  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (!a.startsWith("--")) { o._.push(a); continue; }
    const k = a.slice(2), v = head[++i];
    if (v === undefined) throw new Error(`${a} needs a value`);
    if (k === "env") o.env.push(v);
    else if (k === "deps") {
      const eq = v.indexOf("=");
      if (eq < 1) throw new Error("--deps REL=SRC");
      o.deps.push({ rel: path.normalize(v.slice(0, eq)), src: path.resolve(v.slice(eq + 1)) });
    } else if (single.includes(k)) o[k] = v;
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

async function main([sub, ...rest]) {
  const o = parse(rest);
  if (sub === "keygen" && o.out) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    fs.mkdirSync(o.out, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(o.out, "receipt.key"), privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
    fs.writeFileSync(path.join(o.out, "receipt.pub"), publicKey.export({ type: "spki", format: "pem" }));
    return 0;
  }
  if (sub === "make" && o.repo && o.commit && o.cmd?.length) {
    const { receipt, run } = await makeReceipt({
      repo: o.repo, commit: o.commit, cmd: o.cmd, cwd: o.cwd ?? "", passEnv: o.env, deps: o.deps,
      workdir: o.workdir, timeoutMs: o.timeout ? +o.timeout * 1000 : undefined, keyFile: o.key,
    });
    const json = JSON.stringify(receipt, null, 1) + "\n";
    if (o.out) fs.writeFileSync(o.out, json);
    else process.stdout.write(json);
    process.stderr.write(`exit ${run.exit}; reusable: ${receipt.reusable}${receipt.reusable ? "" : ` (${receipt.notReusable[0]})`}\n`);
    return run.exit === 0 ? 0 : 3;
  }
  if (sub === "check" && o.repo && o.commit && o._.length === 1) {
    let receipt;
    try {
      receipt = JSON.parse(fs.readFileSync(o._[0], "utf8"));
    } catch (e) {
      console.log(`invalid: unreadable receipt (${e.message})`);
      return 1;
    }
    const r = checkReceipt({
      repo: o.repo, commit: o.commit, receipt, pubKeyFile: o.pubkey, deps: o.deps,
      command: o.cmd ?? undefined, passEnv: o.env.length ? o.env : undefined,
    });
    if (!r.valid) {
      console.log(`invalid: ${r.reason}${r.path === null ? "" : `: ${r.path}`}`);
      return 1;
    }
    console.log(`valid: ${r.reason}; recorded exit ${r.exit}`);
    return r.exit === 0 ? 0 : 3;
  }
  console.error(USAGE);
  return 2;
}

main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => {
  console.error(`receipt: ${e.message}`);
  process.exitCode = 2;
});
