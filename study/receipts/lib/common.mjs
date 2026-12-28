// Shared by make and check: canonical JSON, signing, git tree state, disk state, environment.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

export const FORMAT = "reusable-receipt/1";
export const PINNED_NAMES = [
  "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "bun.lock",
  "Cargo.lock", "go.sum", "poetry.lock", "uv.lock", "Gemfile.lock", "composer.lock",
  ".gitmodules", ".gitattributes",
];

export const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

export function canonical(v) {
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (v && typeof v === "object") {
    return "{" + Object.keys(v).filter((k) => v[k] !== undefined).sort()
      .map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
  }
  return JSON.stringify(v);
}

export const git = (repo, args, opts = {}) =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"], ...opts });

export const resolveCommit = (repo, rev) => git(repo, ["rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`]).trim();

/** Git tree of a commit: state of any repo-relative path, and directory listings. */
export class Tree {
  constructor(repo, commit) {
    this.entries = new Map(); // path -> [mode, oid]
    this.children = new Map([["", []]]); // dir -> [[name, mode]]
    const out = git(repo, ["ls-tree", "-r", "-t", "-z", "--full-tree", commit]);
    for (const rec of out.split("\0")) {
      if (!rec) continue;
      const tab = rec.indexOf("\t");
      const [mode, , oid] = rec.slice(0, tab).split(" ");
      const p = rec.slice(tab + 1);
      this.entries.set(p, [mode, oid]);
      const i = p.lastIndexOf("/");
      const dir = i < 0 ? "" : p.slice(0, i);
      if (!this.children.has(dir)) this.children.set(dir, []);
      this.children.get(dir).push([p.slice(i + 1), mode]);
      if (mode === "040000" && !this.children.has(p)) this.children.set(p, []);
    }
  }
  /** A string that changes whenever what a lookup of `p` would see changes. */
  state(p) {
    if (p === "") return "dir";
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) {
      const e = this.entries.get(parts.slice(0, i).join("/"));
      if (!e) return "absent";
      if (e[0] === "120000") return `through-symlink ${e[1]}`;
      if (e[0] === "160000") return `in-submodule ${e[1]}`;
      if (e[0] !== "040000") return "absent";
    }
    const e = this.entries.get(p);
    if (!e) return "absent";
    if (e[0] === "040000") return "dir";
    if (e[0] === "160000") return `submodule ${e[1]}`;
    if (e[0] === "120000") return `symlink ${e[1]}`;
    return `file ${e[0]} ${e[1]}`;
  }
  list(p) {
    const c = this.children.get(p);
    return c ? c.map(([n, m]) => `${n} ${m}`).sort() : null;
  }
  pinned(names) {
    const out = {};
    for (const [p, [mode, oid]] of this.entries) {
      if (mode !== "040000" && names.includes(path.posix.basename(p))) out[p] = `${mode} ${oid}`;
    }
    return out;
  }
}

const hashMemo = new Map();
export function hashFile(p, st) {
  const k = `${p}\0${st.ino}\0${st.size}\0${st.mtimeMs}\0${st.ctimeMs}`;
  let h = hashMemo.get(k);
  if (!h) hashMemo.set(k, (h = sha256(fs.readFileSync(p))));
  return h;
}

/** State of a path on disk (not following a final symlink). */
export function diskState(p) {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return "absent";
    return `error ${e.code}`;
  }
  if (st.isSymbolicLink()) return `symlink ${fs.readlinkSync(p)}`;
  if (st.isDirectory()) return "dir";
  if (st.isFile()) {
    try {
      return `file ${(st.mode & 0o7777).toString(8)} ${hashFile(p, st)}`;
    } catch (e) {
      return `error ${e.code}`;
    }
  }
  return "special";
}

export function diskList(p) {
  try {
    return fs.readdirSync(p, { withFileTypes: true })
      .map((d) => `${d.name} ${d.isDirectory() ? "d" : d.isSymbolicLink() ? "l" : "f"}`).sort();
  } catch {
    return null;
  }
}

/** The whole environment the command gets. HOME and TMPDIR are fresh per run and not compared. */
export function buildEnv(passNames = [], source = process.env) {
  const env = {
    PATH: source.PATH ?? "/usr/bin:/bin",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    TZ: "UTC",
    UV_USE_IO_URING: "0",
    NODE_DISABLE_COMPILE_CACHE: "1",
  };
  for (const n of passNames) if (source[n] !== undefined) env[n] = source[n];
  return env;
}

export const envDigest = (env, passNames) =>
  Object.fromEntries([...new Set([...Object.keys(env), ...passNames])].sort()
    .map((k) => [k, env[k] === undefined ? null : sha256(env[k])]));

export const platformInfo = () => ({ platform: process.platform, arch: process.arch, kernel: os.release() });

function readKey(envName, fileEnv, flag) {
  if (flag) return fs.readFileSync(flag, "utf8");
  if (process.env[envName]) return process.env[envName];
  if (process.env[fileEnv]) return fs.readFileSync(process.env[fileEnv], "utf8");
  throw new Error(`no key: set ${envName} or ${fileEnv}`);
}

export function signReceipt(body, keyFile) {
  const key = crypto.createPrivateKey(readKey("RECEIPT_KEY", "RECEIPT_KEY_FILE", keyFile));
  if (key.asymmetricKeyType !== "ed25519") throw new Error("key is not ed25519");
  return { ...body, sig: crypto.sign(null, Buffer.from(canonical(body)), key).toString("base64") };
}

export function verifyReceipt(receipt, pubFile) {
  const pub = crypto.createPublicKey(readKey("RECEIPT_PUBKEY", "RECEIPT_PUBKEY_FILE", pubFile));
  if (pub.asymmetricKeyType !== "ed25519") throw new Error("public key is not ed25519");
  const { sig, ...body } = receipt;
  return typeof sig === "string" && crypto.verify(null, Buffer.from(canonical(body)), pub, Buffer.from(sig, "base64"));
}
