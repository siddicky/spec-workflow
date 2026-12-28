#!/usr/bin/env node
// Completeness of the read set, independent of history: build a commit in which every
// tracked file the receipt did NOT record is replaced by garbage (same name and mode, so
// listings are unchanged). The checker must call the receipt valid there; then run the test.
// usage (after run.mjs): scramble.mjs --scratch DIR [--minutes M]
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { prepare, execute } from "../lib/make.mjs";
import { checkReceipt } from "../lib/check.mjs";
import { git, buildEnv } from "../lib/common.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const SCRATCH = path.resolve(arg("scratch"));
const RESULTS = path.resolve(arg("results", path.join(HERE, "../results")));
const DEADLINE = Date.now() + +arg("minutes", 30) * 60000;
const clone = `${SCRATCH}/clone0`, outFile = `${RESULTS}/scramble.jsonl`;
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } }) : []);
const done = new Set(read(outFile).map((x) => x.file));
const hash = (s) => crypto.createHash("sha256").update(s).digest("hex");

// One reusable receipt per test file, the first recorded, in the (random) order they were made.
const first = new Map();
for (const r of read(`${RESULTS}/runs.jsonl`)) if (r.traced && r.reusable && !first.has(r.file)) first.set(r.file, r);

function scrambled(receipt) {
  const env = { ...process.env, GIT_INDEX_FILE: `${SCRATCH}/scramble.index`, GIT_AUTHOR_NAME: "s", GIT_AUTHOR_EMAIL: "s@s", GIT_COMMITTER_NAME: "s", GIT_COMMITTER_EMAIL: "s@s" };
  const g = (args, input) => execFileSync("git", ["-C", clone, ...args], { env, input, encoding: "utf8", maxBuffer: 1 << 28 }).trim();
  g(["read-tree", receipt.commit]);
  const junk = g(["hash-object", "-w", "--stdin"], "\u0000<<< scrambled: not an input of this test >>>\n");
  let replaced = 0, kept = 0, info = "";
  for (const rec of git(clone, ["ls-tree", "-r", "-z", receipt.commit]).split("\0").filter(Boolean)) {
    const tab = rec.indexOf("\t"), [mode, type] = rec.slice(0, tab).split(" "), p = rec.slice(tab + 1);
    if (type !== "blob" || mode === "120000" || p in receipt.repo || p in receipt.pinned) { kept++; continue; }
    info += `${mode} ${junk}\t${p}\0`;
    replaced++;
  }
  g(["update-index", "-z", "--index-info"], info);
  const commit = g(["commit-tree", g(["write-tree"]), "-p", receipt.commit, "-m", "scrambled"]);
  return { commit, replaced, kept };
}

for (const [file, rec] of first) {
  if (Date.now() > DEADLINE) break;
  if (done.has(file)) continue;
  const receipt = JSON.parse(fs.readFileSync(`${SCRATCH}/receipts/${hash(rec.key)}.json`, "utf8"));
  const { commit, replaced, kept } = scrambled(receipt);
  const v = checkReceipt({ repo: clone, commit, receipt, pubKeyFile: `${SCRATCH}/eval.pub` });
  const out = { file, a: rec.commit, valid: v.valid, reason: v.reason, replaced, kept };
  if (v.valid) {
    const box = prepare({ repo: clone, commit, workdir: `${SCRATCH}/w` });
    try {
      const run = await execute(box, { cmd: receipt.command, env: buildEnv(), timeoutMs: 240000 });
      const n = (k) => +(new RegExp(`^# ${k} (\\d+)`, "m").exec(run.output)?.[1] ?? -1);
      out.match = (run.exit === 0) === rec.ok && n("pass") === rec.pass && n("fail") === rec.fail && n("skipped") === rec.skipped;
      out.timedOut = run.timedOut;
      if (!out.match) out.tail = run.output.slice(-1500);
    } finally {
      box.cleanup();
    }
  }
  fs.appendFileSync(outFile, JSON.stringify(out) + "\n");
  console.log(`${path.basename(file)} valid=${out.valid} match=${out.match} replaced=${replaced}`);
}
