// Run a command under strace in a clean worktree and turn what it touched into a receipt.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { parseTrace, TRACE_EXPR } from "./trace.mjs";
import {
  FORMAT, PINNED_NAMES, Tree, git, resolveCommit, diskState, diskList, buildEnv, envDigest, platformInfo, signReceipt, sha256,
} from "./common.mjs";

const NOT_OBSERVABLE = [
  "vDSO clock reads (clock_gettime/gettimeofday without a syscall)",
  "CPU instructions that read time or randomness (rdtsc, rdrand), CPU features, core count",
  "file timestamps, inode numbers and owners returned by stat",
  "kernel behaviour, process ids, scheduling order",
  "use of getrandom/urandom by the program itself (every Node process calls them at start)",
];

const LO_UP = "import fcntl,socket,struct\ns=socket.socket()\nfcntl.ioctl(s,0x8914,struct.pack('16sH14x',b'lo',0x41))";

let isolationMemo;
export function canIsolate() {
  if (isolationMemo === undefined) {
    try {
      execFileSync("unshare", ["--net", "--pid", "--fork", "--kill-child", "--mount-proc", "python3", "-I", "-c", LO_UP], { stdio: "ignore" });
      isolationMemo = true;
    } catch {
      isolationMemo = false;
    }
  }
  return isolationMemo;
}

/** Fresh sandbox with a detached worktree of `commit`; returns {root, wt, home, tmp, cleanup}. */
export function prepare({ repo, commit, deps = [], workdir = os.tmpdir() }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(workdir, "rcpt-")));
  const wt = path.join(root, "wt"), home = path.join(root, "home"), tmp = path.join(root, "tmp");
  fs.mkdirSync(home);
  fs.mkdirSync(tmp);
  const cleanup = () => {
    fs.rmSync(root, { recursive: true, force: true });
    try { git(repo, ["worktree", "prune"]); } catch {}
  };
  try {
    git(repo, ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", "--force", wt, commit]);
    for (const d of deps) {
      const dst = path.join(wt, d.rel);
      // Copying over a tracked directory would nest one tree inside the other.
      if (fs.existsSync(dst)) throw new Error(`--deps ${d.rel}: already present in the checkout`);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      execFileSync("cp", ["-a", d.src, dst]);
    }
  } catch (e) {
    cleanup();
    throw e;
  }
  return { root, wt, home, tmp, cleanup };
}

/** Run `cmd` in a prepared sandbox, traced or not. */
export function execute(box, { cmd, cwd = "", env, timeoutMs = 600000, traceFile = null }) {
  const childEnv = { ...env, HOME: box.home, TMPDIR: box.tmp };
  let argv = cmd;
  if (traceFile) {
    argv = ["strace", "-f", "-y", "-qq", "--seccomp-bpf", "-s", "8192", "-e", "signal=none", "-e", TRACE_EXPR,
      "-e", "inject=io_uring_setup:error=ENOSYS", "-o", traceFile, "--", ...cmd];
  }
  if (canIsolate()) {
    argv = ["unshare", "--net", "--pid", "--fork", "--kill-child", "--mount-proc", "/bin/sh", "-c",
      // The shell stays as PID 1 and reaps orphans: a test run as PID 1 behaves differently.
      'python3 -I -c "$0" || exit 125; "$@"; exit $?', LO_UP, ...argv];
  }
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const child = spawn(argv[0], argv.slice(1), { cwd: path.join(box.wt, cwd), env: childEnv, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", timedOut = false;
    const add = (d) => { output = (output + d).slice(-200000); };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
    }, timeoutMs);
    child.on("error", (e) => add(String(e)));
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ exit: code, signal, timedOut, output, ms: Number(process.hrtime.bigint() - t0) / 1e6 });
    });
  });
}

const under = (p, dir) => p === dir || p.startsWith(dir + "/");

/** Classify events into the receipt's inputs. Exported for tests. */
export function analyse({ trace, box, tree, depRels, commonDir, isolated, keyFiles = [] }) {
  const repo = {}, lists = {}, ext = {}, extLists = {};
  const why = new Set(trace.unknown.map((u) => `unknown: ${u}`));
  const own = new Set();
  const writes = { repo: new Set(), outside: new Set() };
  const depDirs = depRels.map((r) => path.join(box.wt, r));
  const linkMemo = new Map();
  const made = new Map(); // symlinks created by the run

  const zone = (p) => {
    if (under(p, commonDir)) return "git";
    if (depDirs.some((d) => under(p, d))) return "deps";
    if (under(p, box.wt)) return under(p, `${box.wt}/.git`) ? "git" : "wt";
    if (under(p, box.root)) return "sandbox";
    if (under(p, "/proc") || under(p, "/sys") || under(p, "/dev")) return "kernel";
    return "ext";
  };
  const rel = (p) => path.relative(box.wt, p);
  const token = (p) => (under(p, box.wt) ? `$WT/${rel(p)}` : p);

  const linkTarget = (p) => {
    if (made.has(p)) return made.get(p);
    const z = zone(p);
    if (z === "kernel" || z === "git") return null;
    if (z === "wt") {
      const e = tree.entries.get(rel(p));
      if (e) return e[0] === "120000" ? git(commonDir, ["cat-file", "blob", e[1]]) : null;
    }
    if (!linkMemo.has(p)) {
      let t = null;
      try { t = fs.readlinkSync(p); } catch {}
      linkMemo.set(p, t);
    }
    return linkMemo.get(p);
  };

  /** Follow symlinks component by component; returns [...links crossed, final path]. */
  const walk = (p, follow) => {
    const links = [];
    let cur = "";
    const parts = p.split("/").filter((s) => s && s !== ".");
    let hops = 0;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] === "..") { cur = cur.slice(0, cur.lastIndexOf("/")); continue; }
      const next = `${cur}/${parts[i]}`;
      const last = i === parts.length - 1;
      const t = !last || follow ? linkTarget(next) : null;
      if (t !== null && ++hops <= 40) {
        links.push(next);
        if (t.startsWith("/")) cur = "";
        parts.splice(i + 1, 0, ...t.split("/").filter((s) => s && s !== "."));
        continue;
      }
      cur = next;
    }
    return { links, final: cur || "/" };
  };

  const isOwn = (p) => {
    for (let q = p; q.length > 1; q = path.dirname(q)) if (own.has(q)) return true;
    return false;
  };

  const record = (p, opened) => {
    if (isOwn(p)) return;
    const z = zone(p);
    if (z === "git") {
      // Every checkout has a .git entry; reading it, or the git directory, is reading git state.
      if (!(p === `${box.wt}/.git` && !opened)) why.add("reads git state");
    } else if (z === "wt") {
      const r = rel(p);
      repo[r] ??= tree.state(r);
    } else if (z === "deps" || z === "ext") {
      const k = token(p);
      ext[k] ??= diskState(p);
      if (ext[k] === "special") why.add(`reads special file ${k}`);
    }
    if (keyFiles.includes(p)) why.add("command touched the signing key file");
  };

  // The kernel opens the interpreter of a script or ELF binary itself: no syscall shows it.
  const interpreters = (file, depth = 0) => {
    const z = zone(file);
    if (depth > 4 || z === "kernel" || z === "git") return;
    let head, fd;
    try {
      fd = fs.openSync(file, "r");
      head = Buffer.alloc(4096);
      head = head.subarray(0, fs.readSync(fd, head, 0, 4096, 0));
    } catch {
      return; // made and removed by the run
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    let interp = null;
    if (head.toString("latin1", 0, 2) === "#!") interp = head.toString("utf8", 2).split("\n")[0].trim().split(/\s+/)[0];
    else if (head.toString("latin1", 0, 4) === "\x7fELF" && head[4] === 2 && head[5] === 1) {
      const off = Number(head.readBigUInt64LE(32)), size = head.readUInt16LE(54), count = head.readUInt16LE(56);
      for (let i = 0; i < count && off + (i + 1) * size <= head.length; i++) {
        const h = off + i * size;
        if (head.readUInt32LE(h) !== 3) continue; // PT_INTERP
        const at = Number(head.readBigUInt64LE(h + 8)), len = Number(head.readBigUInt64LE(h + 32));
        interp = head.toString("utf8", at, at + len - 1);
      }
    } else if (head.toString("latin1", 0, 4) === "\x7fELF") why.add(`unknown: ELF class of ${token(file)}`);
    if (!interp) return;
    if (!interp.startsWith("/")) { why.add(`unknown: relative interpreter in ${token(file)}`); return; }
    const { links, final } = walk(interp, true);
    for (const l of links) record(l, false);
    record(final, true);
    interpreters(final, depth + 1);
  };

  let procReads = 0, urandom = 0;
  for (const ev of trace.events) {
    let p = ev.path;
    if (!p.startsWith("/")) continue; // pipes, sockets and other fd annotations
    p = p.replace(/^\/proc\/self\/root(?=\/)/, "");
    // A lookup through /proc/<pid>/cwd or fd/N cannot be resolved after the run.
    if (/^\/proc\/[^/]+\/(task\/\d+\/)?(cwd|root|fd\/\d+)\/./.test(p)) why.add("unknown: reaches files through /proc");
    const { links, final } = walk(p, ev.follow !== false);
    for (const l of links) record(l, false);
    if (final === "/dev/urandom" || final === "/dev/random") urandom++;
    if (under(final, "/proc")) procReads++;
    if (ev.removes) made.delete(final);
    if (ev.exec) interpreters(final);
    if (ev.kind === "lookup" || ev.kind === "read") record(final, ev.kind === "read");
    else if (ev.kind === "list") {
      if (isOwn(final)) continue;
      const z = zone(final);
      if (z === "git") why.add("reads git state");
      else if (z === "wt") { const r = rel(final); record(final, false); lists[r] ??= tree.list(r); }
      else if (z === "deps" || z === "ext") { record(final, false); extLists[token(final)] ??= diskList(final); }
    } else if (ev.kind === "create" || ev.kind === "write") {
      const z = zone(final);
      if (z === "git") why.add("writes git state");
      else if (z === "wt" || z === "deps") writes.repo.add(rel(final));
      else if (z === "ext") writes.outside.add(final);
      if (ev.kind === "create") own.add(final);
      if (typeof ev.target === "string") made.set(final, ev.target);
    }
  }
  if (writes.repo.size) why.add(`writes into the checkout: ${[...writes.repo].sort()[0]}`);
  if (writes.outside.size) why.add(`writes outside the sandbox: ${[...writes.outside].sort()[0]}`);

  const listened = new Set();
  let loopback = false, external = false;
  for (const n of trace.net) {
    if (n.family === "unix") {
      if (n.abstract || n.op === "bind") continue;
      if (!under(n.addr, box.root) && n.addr.startsWith("/")) {
        if (n.failed) record(n.addr, false);
        else why.add(`talks to a unix socket outside the sandbox: ${n.addr}`);
      }
    } else if (n.op === "bind") {
      listened.add(n.port);
    } else if (/^127\.|^::1$|^::ffff:127\.|^0\.0\.0\.0$|^::$/.test(n.addr)) loopback = true;
    else external = true;
  }
  if (external) why.add("uses the external network");
  if (loopback && !isolated) why.add("uses loopback without network isolation");

  return {
    repo, lists, ext, extLists,
    reusable: why.size === 0,
    notReusable: [...why].sort().slice(0, 40),
    observed: {
      network: external ? "external" : loopback ? "loopback" : "none",
      isolatedNetwork: isolated,
      clockSyscalls: trace.observed.clockSyscalls,
      getrandomSyscalls: trace.observed.getrandom,
      urandomReads: urandom,
      procReads,
      writesIntoCheckout: writes.repo.size,
      writesOutside: writes.outside.size,
    },
  };
}

export async function makeReceipt({ repo, commit, cmd, cwd = "", passEnv = [], deps = [], workdir, timeoutMs, keyFile, pin = PINNED_NAMES }) {
  repo = fs.realpathSync(repo);
  const oid = resolveCommit(repo, commit);
  const tree = new Tree(repo, oid);
  const commonDir = fs.realpathSync(path.resolve(repo, git(repo, ["rev-parse", "--git-common-dir"]).trim()));
  const env = buildEnv(passEnv);
  const box = prepare({ repo, commit: oid, deps, workdir });
  try {
    const traceFile = path.join(box.root, "trace.log");
    const run = await execute(box, { cmd, cwd, env, timeoutMs, traceFile });
    const text = fs.readFileSync(traceFile, "latin1");
    const trace = parseTrace(text, path.join(box.wt, cwd));
    const keys = [keyFile, process.env.RECEIPT_KEY_FILE].filter(Boolean).map((k) => path.resolve(k));
    const inputs = analyse({ trace, box, tree, depRels: deps.map((d) => d.rel), commonDir, isolated: canIsolate(), keyFiles: keys });
    if (cwd) inputs.repo[cwd] ??= tree.state(cwd);
    if (run.timedOut || run.signal || run.exit === null) {
      inputs.reusable = false;
      inputs.notReusable.push("run timed out or was killed");
    }
    // Arguments that name repo paths are inputs even if the command never opened them.
    const body = {
      format: FORMAT,
      commit: oid,
      command: cmd,
      cwd,
      exit: run.exit,
      signal: run.signal,
      durationMs: Math.round(run.ms),
      outputSha256: sha256(run.output),
      env: envDigest(env, passEnv),
      passEnv,
      deps: deps.map((d) => d.rel),
      platform: platformInfo(),
      pinNames: pin,
      pinned: tree.pinned(pin),
      ...inputs,
      notObservable: NOT_OBSERVABLE,
    };
    return { receipt: signReceipt(body, keyFile), output: run.output, run, traceBytes: text.length };
  } finally {
    box.cleanup();
  }
}
