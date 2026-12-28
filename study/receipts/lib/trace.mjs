// Turns an `strace -f -y` log into ordered file-system events. Anything it cannot
// interpret is reported in `unknown`, which makes the receipt non-reusable.
import path from "node:path";

export const TRACE_EXPR =
  "trace=%file,%process,%network,getdents,getdents64,fchdir,getrandom,io_uring_setup,io_uring_enter," +
  "io_uring_register,open_by_handle_at,clock_gettime,gettimeofday,time";

const ESC = { n: "\n", t: "\t", r: "\r", v: "\v", f: "\f", '"': '"', "\\": "\\" };

/** Decode a C-escaped strace string (bytes, so UTF-8 is rebuilt at the end). */
export function unescape(s) {
  if (!s.includes("\\")) return Buffer.from(s, "latin1").toString("utf8");
  const out = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== "\\") { out.push(s.charCodeAt(i)); continue; }
    const c = s[++i];
    const oct = /^[0-7]{1,3}/.exec(s.slice(i, i + 3));
    if (oct) { out.push(parseInt(oct[0], 8)); i += oct[0].length - 1; }
    else if (c === "x") { out.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
    else out.push((ESC[c] ?? c).charCodeAt(0));
  }
  return Buffer.from(out).toString("utf8");
}

/** Split an argument list at top-level commas. */
export function splitArgs(s) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') { for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === "\\") i++; }
    else if (c === "<" && /(\d|AT_FDCWD)$/.test(s.slice(Math.max(0, i - 8), i))) { while (i < s.length && s[i] !== ">") i++; }
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) { out.push(s.slice(start, i).trim()); start = i + 1; }
  }
  out.push(s.slice(start).trim());
  return out;
}

const str = (a) => {
  const m = /^"((?:[^"\\]|\\.)*)"(\.\.\.)?$/s.exec(a ?? "");
  return m && !m[2] ? unescape(m[1]) : null;
};
const fdPath = (a) => {
  const m = /^(?:AT_FDCWD|-?\d+)<(.*)>(?:\(deleted\))?$/s.exec(a ?? "");
  return m ? unescape(m[1]).replace(/ \(deleted\)$/, "") : null;
};

// name -> [dirfd index or null, path index, follow final symlink]
const LOOKUPS = {
  stat: [null, 0, true], lstat: [null, 0, false], stat64: [null, 0, true], access: [null, 0, true],
  newfstatat: [0, 1, "flag3"], fstatat64: [0, 1, "flag3"], statx: [0, 1, "flag2"],
  faccessat: [0, 1, true], faccessat2: [0, 1, "flag3"], readlink: [null, 0, false], readlinkat: [0, 1, false],
  statfs: [null, 0, true], getxattr: [null, 0, true], lgetxattr: [null, 0, false], listxattr: [null, 0, true],
  llistxattr: [null, 0, false],
};
// name -> list of [dirfd index or null, path index]: paths the call changes
const WRITES = {
  mkdir: [[null, 0]], mkdirat: [[0, 1]], rmdir: [[null, 0]], unlink: [[null, 0]], unlinkat: [[0, 1]],
  rename: [[null, 0], [null, 1]], renameat: [[0, 1], [2, 3]], renameat2: [[0, 1], [2, 3]],
  link: [[null, 0], [null, 1]], linkat: [[0, 1], [2, 3]], symlink: [[null, 1]], symlinkat: [[1, 2]],
  chmod: [[null, 0]], fchmodat: [[0, 1]], fchmodat2: [[0, 1]], chown: [[null, 0]], lchown: [[null, 0]],
  fchownat: [[0, 1]], truncate: [[null, 0]], utime: [[null, 0]], utimes: [[null, 0]], futimesat: [[0, 1]],
  utimensat: [[0, 1]], mknod: [[null, 0]], mknodat: [[0, 1]], setxattr: [[null, 0]], lsetxattr: [[null, 0]],
  removexattr: [[null, 0]], lremovexattr: [[null, 0]],
};
const HARMLESS = new Set([
  "exit", "exit_group", "wait4", "waitid", "waitpid", "socket", "socketpair", "setsockopt", "getsockopt",
  "getpeername", "getsockname", "shutdown", "accept", "accept4", "listen", "recvfrom", "recvmsg", "recvmmsg",
  "kill", "tkill", "tgkill", "rt_sigqueueinfo", "pidfd_open", "pidfd_send_signal", "pidfd_getfd",
  "set_tid_address", "arch_prctl", "prctl", "unshare", "setns", "getcwd", "getpid", "gettid", "getppid",
  "sendfile", "sendfile64", // move bytes between descriptors that were already opened
]);

function joinLines(text) {
  const pending = new Map();
  const calls = [];
  for (const line of text.split("\n")) {
    const m = /^(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = +m[1];
    let body = m[2];
    if (body.startsWith("+++")) {
      const sup = /superseded by execve in pid (\d+)/.exec(body);
      if (sup && pending.has(+sup[1])) { pending.set(pid, pending.get(+sup[1])); pending.delete(+sup[1]); }
      continue;
    }
    if (body.startsWith("---")) continue;
    if (body.endsWith("<unfinished ...>")) { pending.set(pid, body.slice(0, -"<unfinished ...>".length).trimEnd()); continue; }
    const r = /^<\.\.\. (\S+) resumed>\s?(.*)$/.exec(body);
    if (r) {
      const head = pending.get(pid);
      pending.delete(pid);
      if (head === undefined) { calls.push({ pid, bad: line }); continue; }
      body = head + r[2];
    }
    const c = /^([a-z0-9_]+)\((.*)\)\s+=\s+(.*)$/s.exec(body);
    if (!c) { calls.push({ pid, bad: line }); continue; }
    calls.push({ pid, name: c[1], args: c[2], ret: c[3] });
  }
  return calls;
}

/**
 * events: {kind: "lookup"|"read"|"list"|"write"|"create"|"exec", path, follow}
 */
export function parseTrace(text, initialCwd) {
  const calls = joinLines(text);
  const unknown = new Set();
  const events = [];
  const observed = { getrandom: 0, urandom: 0, clockSyscalls: 0, procReads: 0 };
  const net = [];
  const parents = new Map();
  for (const c of calls) {
    if (/^(clone3?|fork|vfork)$/.test(c.name ?? "") && /^\d+/.test(c.ret)) {
      parents.set(parseInt(c.ret, 10), { pid: c.pid, share: /CLONE_FS\b/.test(c.args) });
    }
  }
  const cwds = new Map();
  const cwdOf = (pid) => {
    let cell = cwds.get(pid);
    if (cell) return cell;
    const p = parents.get(pid);
    if (p) { const pc = cwdOf(p.pid); cell = p.share ? pc : { dir: pc.dir }; }
    else cell = { dir: initialCwd };
    cwds.set(pid, cell);
    return cell;
  };

  for (const c of calls) {
    if (c.bad) { unknown.add(`unparsed: ${c.bad.slice(0, 120)}`); continue; }
    const { pid, name, ret } = c;
    const cwd = cwdOf(pid);
    const args = splitArgs(c.args);
    const failed = ret.startsWith("-1");
    const errno = failed ? ret.split(" ")[1] : null;
    for (const a of args) {
      if (a.startsWith("AT_FDCWD<")) { cwd.dir = fdPath(a) ?? cwd.dir; break; }
    }
    const resolve = (fdi, pi) => {
      const p = str(args[pi]);
      if (p === null) {
        if (args[pi] === "NULL" && fdi !== null) return fdPath(args[fdi]);
        unknown.add(`unreadable path in ${name}`);
        return null;
      }
      let base = cwd.dir;
      if (fdi !== null) {
        base = fdPath(args[fdi]);
        if (base === null && !p.startsWith("/")) {
          if (errno !== "EBADF") unknown.add(`no directory for ${name}`);
          return null;
        }
      }
      if (p === "") return fdi === null ? null : base;
      // Keep ".." unnormalised: it must be applied after symlinks are followed.
      return p.startsWith("/") ? p : `${base.replace(/\/$/, "")}/${p}`;
    };

    if (name === "open" || name === "openat" || name === "openat2" || name === "creat") {
      const at = name === "openat" || name === "openat2";
      const p = resolve(at ? 0 : null, at ? 1 : 0);
      if (p === null) continue;
      const flags = name === "creat" ? "O_WRONLY|O_CREAT|O_TRUNC" : args[at ? 2 : 1] ?? "";
      if (name === "openat2" && /RESOLVE_IN_ROOT/.test(flags)) unknown.add("openat2 RESOLVE_IN_ROOT");
      const writes = /O_WRONLY|O_RDWR|O_CREAT|O_TRUNC/.test(flags);
      const follow = !/O_NOFOLLOW/.test(flags);
      const real = failed ? null : fdPath(ret.split(" ")[0]);
      const both = real && real.startsWith("/") && real !== p ? [p, real] : [p];
      for (const q of both) {
        if (failed) {
          events.push({ kind: "lookup", path: q, follow });
          if (writes && !["ENOENT", "EEXIST", "EISDIR", "ENOTDIR"].includes(errno)) events.push({ kind: "write", path: q });
        } else if (writes && /O_TRUNC|O_EXCL/.test(flags)) events.push({ kind: "create", path: q, follow });
        else {
          events.push({ kind: /O_PATH|O_DIRECTORY/.test(flags) ? "lookup" : "read", path: q, follow });
          if (writes) events.push({ kind: "write", path: q, follow });
        }
      }
    } else if (name in LOOKUPS) {
      const [fdi, pi, follow] = LOOKUPS[name];
      const p = resolve(fdi, pi);
      if (p === null) continue;
      const f = typeof follow === "string" ? !/AT_SYMLINK_NOFOLLOW/.test(args[+follow.slice(4)] ?? "") : follow;
      events.push({ kind: name.startsWith("readlink") ? "read" : "lookup", path: p, follow: f });
    } else if (name in WRITES) {
      WRITES[name].forEach(([fdi, pi], i) => {
        const p = resolve(fdi, pi);
        if (p === null) return;
        const source = /^(rename|link)/.test(name) && i === 0;
        if (failed) events.push({ kind: "lookup", path: p, follow: false });
        else {
          if (source) events.push({ kind: "read", path: p, follow: false });
          const creates = /^mkdir|^symlink|^mknod/.test(name) || (/^(rename|link)/.test(name) && i === 1);
          // Remember where links made by the run point: they may be gone by analysis time.
          const target = name === "symlink" || name === "symlinkat" ? str(args[0]) : undefined;
          const removes = /^unlink|^rmdir/.test(name) || (source && name.startsWith("rename"));
          events.push({ kind: creates ? "create" : "write", path: p, follow: false, target, removes });
        }
      });
    } else if (name === "execve" || name === "execveat") {
      const p = name === "execve" ? resolve(null, 0) : resolve(0, 1);
      if (p !== null) events.push({ kind: failed ? "lookup" : "read", path: p, follow: true, exec: !failed });
    } else if (name === "chdir") {
      const p = resolve(null, 0);
      if (p === null) continue;
      events.push({ kind: "lookup", path: p, follow: true });
      if (!failed) cwd.dir = path.posix.normalize(p);
    } else if (name === "fchdir") {
      if (!failed) cwd.dir = fdPath(args[0]) ?? (unknown.add("fchdir"), cwd.dir);
    } else if (name === "getdents" || name === "getdents64") {
      const p = fdPath(args[0]);
      if (p === null) unknown.add("getdents without path");
      else if (!failed) events.push({ kind: "list", path: p });
    } else if (name === "inotify_add_watch") {
      const p = str(args[1]);
      if (p !== null) events.push({ kind: "lookup", path: p.startsWith("/") ? p : `${cwd.dir}/${p}`, follow: true });
      unknown.add("inotify watch (result depends on events)");
    } else if (name === "connect" || name === "sendto" || name === "sendmsg" || name === "sendmmsg" || name === "bind") {
      const a = c.args;
      const un = /sa_family=AF_UNIX, sun_path=(@?)"((?:[^"\\]|\\.)*)"/.exec(a);
      const in4 = /sa_family=AF_INET, sin_port=htons\((\d+)\), sin_addr=inet_addr\("([^"]+)"\)/.exec(a);
      const in6 = /sa_family=AF_INET6, sin6_port=htons\((\d+)\).*?inet_pton\(AF_INET6, "([^"]+)"/.exec(a);
      if (un) net.push({ op: name, family: "unix", abstract: un[1] === "@", addr: unescape(un[2]), failed, errno });
      else if (in4 || in6) {
        const [, port, addr] = in4 || in6;
        net.push({ op: name, family: "ip", addr, port: +port, failed, errno });
      } else if (/sa_family=AF_(?!NETLINK|UNSPEC)/.test(a)) unknown.add(`network family in ${name}`);
    } else if (name === "getrandom") observed.getrandom++;
    else if (name === "clock_gettime" || name === "gettimeofday" || name === "time") observed.clockSyscalls++;
    else if (/^io_uring_/.test(name)) { if (!failed) unknown.add(`${name} succeeded (file access through it is invisible)`); }
    else if (/^(clone3?|fork|vfork)$/.test(name) || HARMLESS.has(name)) continue;
    else unknown.add(`syscall ${name}`);
  }
  return { events, unknown: [...unknown], observed, net };
}
