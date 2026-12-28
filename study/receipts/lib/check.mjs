// Is a receipt still good at another commit? Fails closed.
import fs from "node:fs";
import path from "node:path";
import {
  FORMAT, Tree, git, resolveCommit, diskState, diskList, buildEnv, envDigest, platformInfo, verifyReceipt,
} from "./common.mjs";

const KEYS = [
  "format", "commit", "command", "cwd", "exit", "signal", "durationMs", "outputSha256", "env", "passEnv", "deps",
  "platform", "pinNames", "pinned", "repo", "lists", "ext", "extLists", "reusable", "notReusable", "observed",
  "notObservable", "sig",
].sort().join();

const firstDiff = (a, b) => {
  const x = new Set(a ?? []), y = new Set(b ?? []);
  const gone = [...x].filter((v) => !y.has(v)), added = [...y].filter((v) => !x.has(v));
  return [gone.length ? `-${gone[0]}` : "", added.length ? `+${added[0]}` : ""].filter(Boolean).join(" ");
};

/**
 * Returns {valid, reason, path, diffs}. `diffs` lists every difference found, so that
 * callers can see what a looser policy would have decided.
 */
export function checkReceipt({ repo, commit, receipt, pubKeyFile, deps = [], command, passEnv, tree }) {
  const no = (reason, p = null, diffs = []) => ({ valid: false, reason, path: p, diffs });
  try {
    if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return no("not a receipt");
    if (!verifyReceipt(receipt, pubKeyFile)) return no("bad signature");
    if (receipt.format !== FORMAT) return no(`unknown format ${receipt.format}`);
    if (Object.keys(receipt).sort().join() !== KEYS) return no("unknown or missing field");
    repo = fs.realpathSync(repo);
    const oid = resolveCommit(repo, commit);
    if (command && JSON.stringify(command) !== JSON.stringify(receipt.command)) return no("different command");
    if (!receipt.reusable) return no(`not reusable: ${receipt.notReusable[0]}`);
    const want = passEnv ?? receipt.passEnv;
    if (JSON.stringify([...want].sort()) !== JSON.stringify([...receipt.passEnv].sort())) return no("different environment variable list");
    const now = envDigest(buildEnv(want), want);
    for (const k of new Set([...Object.keys(now), ...Object.keys(receipt.env)])) {
      if (now[k] !== receipt.env[k]) return no("environment changed", k);
    }
    for (const [k, v] of Object.entries(platformInfo())) if (receipt.platform[k] !== v) return no("platform changed", k);

    tree ??= new Tree(repo, oid);
    const diffs = [];
    const add = (kind, p, detail) => diffs.push({ kind, path: p, detail });
    const depSrc = new Map(deps.map((d) => [d.rel, fs.realpathSync(d.src)]));
    for (const r of receipt.deps) {
      if (!depSrc.has(r)) return no("dependency directory not supplied", r);
      if (tree.state(r) !== "absent") add("repo", r, "now tracked in the repository");
    }
    const local = (k) => {
      if (!k.startsWith("$WT/")) return k;
      const r = k.slice(4);
      for (const [rel, src] of depSrc) if (r === rel || r.startsWith(rel + "/")) return src + r.slice(rel.length);
      return null;
    };
    for (const [p, s] of Object.entries(receipt.repo)) {
      const t = tree.state(p);
      if (t !== s) add("repo", p, `${s.split(" ")[0]} -> ${t.split(" ")[0]}`);
    }
    for (const [p, l] of Object.entries(receipt.lists)) {
      const t = tree.list(p);
      if (JSON.stringify(t) !== JSON.stringify(l)) add("listing", p || ".", firstDiff(l, t));
    }
    for (const [p, s] of Object.entries(receipt.ext)) {
      const q = local(p);
      if (q === null || diskState(q) !== s) add("external", p, "changed");
    }
    for (const [p, l] of Object.entries(receipt.extLists)) {
      const q = local(p);
      const t = q === null ? null : diskList(q);
      if (q === null || JSON.stringify(t) !== JSON.stringify(l)) add("external-listing", p, firstDiff(l, t));
    }
    const pins = tree.pinned(receipt.pinNames);
    for (const p of new Set([...Object.keys(pins), ...Object.keys(receipt.pinned)])) {
      if (pins[p] !== receipt.pinned[p]) add("pinned", p, "lockfile or pinned file changed");
    }
    if (diffs.length) {
      diffs.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      return no(`${diffs[0].kind} changed (${diffs[0].detail})`, diffs[0].path, diffs);
    }
    return { valid: true, reason: "all recorded inputs unchanged", path: null, diffs, exit: receipt.exit };
  } catch (e) {
    return no(`error: ${e.message.split("\n")[0]}`);
  }
}
