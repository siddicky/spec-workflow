// The two ways the environment import touches a path, in one place, so every call site follows one rule: a path is resolved
// the way the OS resolves it, and any error other than "does not exist" (ENOENT) fails closed.
//
// Both go through the default `fs` object, looked up at call time, so a test that patches fs.readFileSync or
// fs.realpathSync.native sees every call.
import fs from "node:fs";
import path from "node:path";

const parentOfMissing = (raw) =>
  Object.assign(new Error(`${JSON.stringify(raw)} has a ".." after a directory that does not exist; the OS resolves no such path`), { code: "ENOENT" });

// A path as the OS resolves it: fs.realpathSync.native (realpath(3)) on the longest prefix of the path, spelled as given,
// that exists, with the missing rest appended. Never path.resolve, path.join or the JS realpath on the path first: each
// collapses "link/.." lexically, which names a different directory than the OS does when "link" is a symlink.
// Only ENOENT walks up to a shorter prefix; any other error (EACCES, ELOOP, ENOTDIR, EIO) is thrown.
// { mustExist: true } throws ENOENT instead of appending a missing rest.
export function nativePath(p, { mustExist = false } = {}) {
  const raw = String(p);
  const abs = path.isAbsolute(raw) ? raw : `${process.cwd()}${path.sep}${raw}`;
  const parts = abs.split(path.sep);
  for (let n = parts.length; n > 0; n--) {
    const prefix = parts.slice(0, n).join(path.sep) || path.sep;
    let base;
    try {
      base = fs.realpathSync.native(prefix);
    } catch (e) {
      if (e?.code !== "ENOENT") throw e;
      if (mustExist) throw e;
      continue;
    }
    // nothing in the rest exists, so no symlink in it can be followed: joining it names what the OS would create. A ".."
    // there is refused: the OS answers ENOENT for "missing/..", while joining it would name the existing parent.
    const rest = parts.slice(n).filter((c) => c !== "" && c !== ".");
    if (rest.includes("..")) throw parentOfMissing(raw);
    return rest.length ? path.join(base, ...rest) : base;
  }
  throw Object.assign(new Error(`no part of ${JSON.stringify(raw)} exists`), { code: "ENOENT" });
}

// A file's contents, or null when it does not exist (ENOENT). Any other error (EACCES, EISDIR, EIO, ...) is thrown.
export function readIfExists(file, options) {
  try {
    return fs.readFileSync(file, options);
  } catch (e) {
    if (e?.code === "ENOENT") return null;
    throw e;
  }
}
