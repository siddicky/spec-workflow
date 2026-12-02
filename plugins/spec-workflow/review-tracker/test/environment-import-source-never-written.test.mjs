import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { importEnvironment } from "../bin/import-environment.mjs";
import { RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { childEnv } from "./helpers/node-report.mjs";
import { git, makeRepo, recipeFor, tmpRoot, write } from "./helpers/realign.mjs";

const cli = fileURLToPath(new URL("../bin/import-environment.mjs", import.meta.url));

// path -> sha256 of every file under dir (a symlink by its link text), directories by name
function mapOf(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      const st = fs.lstatSync(p);
      const rel = path.relative(dir, p);
      if (st.isSymbolicLink()) out[rel] = `link:${fs.readlinkSync(p)}`;
      else if (st.isDirectory()) { out[rel] = "dir"; walk(p); } else out[rel] = crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
    }
  };
  walk(dir);
  return out;
}

// what lstat, readlink, existsSync and the bytes say about one path
function stateOf(p) {
  let st = null;
  try { st = fs.lstatSync(p); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (!st) return { kind: "absent" };
  const s = { kind: st.isSymbolicLink() ? "symlink" : st.isFile() ? "file" : "other", resolves: fs.existsSync(p) };
  if (st.isSymbolicLink()) s.link = fs.readlinkSync(p);
  if (s.resolves && fs.statSync(p).isFile()) s.bytes = fs.readFileSync(p, "latin1");
  return s;
}

// a source and a clone of it on branch "feature", in a fresh root
function fixture() {
  const root = tmpRoot("rt-never-written-");
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  const source = makeRepo(root, "source", { recipe: "none" });
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), recipeFor());
  // no rule of the source's own ignores the recipe, so the target's clone needs an exclude update
  fs.writeFileSync(path.join(source, ".git", "info", "exclude"), "# source exclude\n");
  const target = path.join(root, "target");
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");
  return {
    root, state, source, target,
    sourceExclude: path.join(source, ".git", "info", "exclude"),
    targetExclude: path.join(target, ".git", "info", "exclude"),
    targetRecipe: path.join(target, RECIPE_DIR, RECIPE_FILE),
    env: childEnv({ REVIEW_TRACKER_STATE_DIR: state }),
  };
}

// runs the documented CLI on the fixture after the case's setup and checks what stays as it was
function run(f, { refused }) {
  const ignored = spawnSync("git", ["-C", f.target, "check-ignore", "-q", "--", `${RECIPE_DIR}/${RECIPE_FILE}`], { encoding: "utf8", env: f.env });
  assert.ifError(ignored.error);
  assert.equal(ignored.status, 1, `the fixture needs an exclude update: ${ignored.stderr}`);
  const before = {
    sourceGit: mapOf(path.join(f.source, ".git")),
    sourceExclude: stateOf(f.sourceExclude),
    targetExclude: stateOf(f.targetExclude),
  };
  const r = spawnSync(process.execPath, [cli, f.target, "--from", f.source], { encoding: "utf8", env: f.env });
  assert.ifError(r.error);
  const said = `${r.stdout}${r.stderr}`;
  // the source is untouched whatever the outcome
  assert.deepEqual(mapOf(path.join(f.source, ".git")), before.sourceGit, said);
  assert.deepEqual(stateOf(f.sourceExclude), before.sourceExclude, said);
  f.extraSourceCheck?.();
  if (f.secret) {
    // a secret's bytes are neither printed nor copied into a file the import wrote
    assert.doesNotMatch(said, /SECRET=1/, "the secret is not in any output");
    assert.equal(fs.readFileSync(f.secret, "utf8"), "SECRET=1\n", "the secret file is untouched");
    assert.equal(fs.existsSync(f.targetRecipe), false, "no recipe was written");
    for (const entry of fs.readdirSync(path.dirname(f.targetExclude))) {
      if (entry !== "exclude") assert.doesNotMatch(fs.readFileSync(path.join(path.dirname(f.targetExclude), entry), "utf8"), /SECRET=1/, `${entry} holds no secret`);
    }
  }
  if (refused) {
    assert.equal(r.status, 1, said);
    assert.match(r.stderr, new RegExp(`${path.join(f.source, ".git").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), `the reason names the source path it protects: ${said}`);
    assert.equal(stateOf(f.targetRecipe).kind, "absent", said);
    assert.deepEqual(stateOf(f.targetExclude), before.targetExclude, said);
  } else {
    assert.equal(r.status, 0, said);
  }
  return said;
}

const dangle = (f, text) => {
  // the source's exclude becomes a symlink whose target does not exist; the target's exclude is removed
  fs.unlinkSync(f.sourceExclude);
  fs.unlinkSync(f.targetExclude);
  fs.symlinkSync(text, f.sourceExclude);
  assert.equal(fs.existsSync(f.sourceExclude), false);
};

test("P-6.3 the import writes nothing a source's git reads: its exclude through every link, its git dir, case aliases", async (t) => {
  const cases = {
    "(a) the target's .git/info is a symlink to the source's .git/info": (f) => {
      fs.rmSync(path.join(f.target, ".git", "info"), { recursive: true });
      fs.symlinkSync(path.join(f.source, ".git", "info"), path.join(f.target, ".git", "info"));
    },
    "(b) sibling checkouts sharing a directory named ..cache (R-1)": (f) => {
      const shared = path.join(f.source, "..cache");
      const sourceInfo = path.join(f.source, ".git", "info");
      fs.renameSync(sourceInfo, shared);
      fs.symlinkSync(shared, sourceInfo);
      fs.rmSync(path.join(f.target, ".git", "info"), { recursive: true });
      fs.symlinkSync(shared, path.join(f.target, ".git", "info"));
      fs.writeFileSync(path.join(sourceInfo, "exclude"), "# source exclude\n");
    },
    "(c) a nested target whose .git/info and the source's resolve to one shared directory (R-2)": (f) => {
      const nested = path.join(f.source, "nested");
      git(f.root, "clone", "-q", f.source, nested);
      git(nested, "checkout", "-q", "-b", "feature");
      f.target = nested;
      f.targetExclude = path.join(nested, ".git", "info", "exclude");
      f.targetRecipe = path.join(nested, RECIPE_DIR, RECIPE_FILE);
      const sourceInfo = path.join(f.source, ".git", "info");
      const shared = path.join(nested, "shared-info");
      fs.renameSync(sourceInfo, shared);
      fs.symlinkSync(shared, sourceInfo);
      fs.rmSync(path.join(nested, ".git", "info"), { recursive: true });
      fs.symlinkSync(shared, path.join(nested, ".git", "info"));
      fs.writeFileSync(path.join(sourceInfo, "exclude"), "# source exclude\n");
    },
    "(d) the source's exclude is a dangling symlink to the target's exclude (R-3)": (f) => dangle(f, f.targetExclude),
    "(e) as (d) through two symlinks, the first dangling hop in a directory of the source": (f) => {
      const hops = path.join(f.source, ".git", "hops");
      fs.mkdirSync(hops);
      fs.symlinkSync(f.targetExclude, path.join(hops, "h1"));
      dangle(f, path.join(hops, "h1"));
    },
    "(f) as (d) with the last component spelled EXCLUDE": (f) => dangle(f, path.join(f.target, ".git", "info", "EXCLUDE")),
    "(g) as (d) with the target's .git/info removed and the link spelling it .git/INFO/exclude": (f) => {
      fs.rmSync(path.join(f.target, ".git", "info"), { recursive: true });
      fs.unlinkSync(f.sourceExclude);
      fs.symlinkSync(path.join(f.target, ".git", "INFO", "exclude"), f.sourceExclude);
    },
    "(i) the target's exclude is a hard link to the source's exclude": (f) => {
      fs.unlinkSync(f.targetExclude);
      fs.linkSync(f.sourceExclude, f.targetExclude);
    },
    "(j) a source checkout nested in the target, the target's .git/info a symlink to a plain directory of that source": (f) => {
      // the source lives inside the target; the target's .git/info resolves into a plain directory of the source checkout
      const nested = path.join(f.target, "nested-src");
      fs.renameSync(f.source, nested);
      f.source = nested;
      f.sourceExclude = path.join(nested, ".git", "info", "exclude");
      const plain = path.join(nested, "somedir");
      fs.mkdirSync(plain);
      fs.rmSync(path.join(f.target, ".git", "info"), { recursive: true });
      fs.symlinkSync(plain, path.join(f.target, ".git", "info"));
      f.extraSourceCheck = () => assert.equal(fs.existsSync(path.join(plain, "exclude")), false, "nothing is written into the source checkout");
    },
    "(k) the target's exclude is a hard link to a listed secret file of the source (SECRET=1)": (f) => {
      const secret = path.join(f.source, ".env.local");
      fs.writeFileSync(secret, "SECRET=1\n");
      fs.writeFileSync(path.join(f.source, RECIPE_DIR, RECIPE_FILE), JSON.stringify(recipeFor({ secret_files: [".env.local"] })));
      fs.unlinkSync(f.targetExclude);
      fs.linkSync(secret, f.targetExclude);
      f.secret = secret;
    },
  };
  for (const [name, setup] of Object.entries(cases)) {
    await t.test(name, (u) => {
      const f = fixture();
      u.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
      setup(f);
      run(f, { refused: true });
    });
  }

  await t.test("(l) the target's .git/info is a symlink into a source directory whose `exclude` is a declared secret: refused, the secret never read", (u) => {
    const f = fixture();
    u.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
    const sdir = path.join(f.source, "sdir");
    fs.mkdirSync(sdir);
    const secret = path.join(sdir, "exclude");
    fs.writeFileSync(secret, "SECRET=1\n");
    fs.writeFileSync(path.join(f.source, RECIPE_DIR, RECIPE_FILE), JSON.stringify(recipeFor({ secret_files: ["sdir/exclude"] })));
    fs.rmSync(path.join(f.target, ".git", "info"), { recursive: true });
    fs.symlinkSync(sdir, path.join(f.target, ".git", "info"));
    const secretReal = fs.realpathSync(secret);
    let reads = 0;
    const orig = fs.readFileSync;
    fs.readFileSync = function (p, ...rest) {
      try {
        if ((typeof p === "string" || p instanceof URL) && fs.realpathSync(p) === secretReal) reads++;
      } catch { /* a path that does not resolve is not the secret */ }
      return orig.call(this, p, ...rest);
    };
    let out = "";
    const sink = { write: (s) => { out += s; } };
    let code;
    const savedState = process.env.REVIEW_TRACKER_STATE_DIR;
    process.env.REVIEW_TRACKER_STATE_DIR = f.state;
    try {
      code = importEnvironment({ argv: [f.target, "--from", f.source], stdout: sink, stderr: sink, env: process.env });
    } finally {
      fs.readFileSync = orig;
      if (savedState === undefined) delete process.env.REVIEW_TRACKER_STATE_DIR;
      else process.env.REVIEW_TRACKER_STATE_DIR = savedState;
    }
    assert.equal(code, 1, out);
    assert.equal(reads, 0, "the secret file was read");
    assert.match(out, /the git exclude file of the target .* lies inside the source/, out);
    assert.doesNotMatch(out, /SECRET=1/);
    assert.equal(orig.call(fs, secret, "utf8"), "SECRET=1\n", "the secret file is untouched");
    assert.equal(stateOf(f.targetRecipe).kind, "absent", out);
  });

  // in-process import with every readFileSync of a declared secret counted (by resolved identity)
  const importCountingReads = (f, secretPath) => {
    const secretReal = fs.realpathSync(secretPath);
    let reads = 0;
    const orig = fs.readFileSync;
    fs.readFileSync = function (p, ...rest) {
      try {
        if ((typeof p === "string" || p instanceof URL) && fs.realpathSync(p) === secretReal) reads++;
      } catch { /* a path that does not resolve is not the secret */ }
      return orig.call(this, p, ...rest);
    };
    let out = "";
    const sink = { write: (s) => { out += s; } };
    let code;
    const savedState = process.env.REVIEW_TRACKER_STATE_DIR;
    process.env.REVIEW_TRACKER_STATE_DIR = f.state;
    try {
      code = importEnvironment({ argv: [f.target, "--from", f.source], stdout: sink, stderr: sink, env: process.env });
    } finally {
      fs.readFileSync = orig;
      if (savedState === undefined) delete process.env.REVIEW_TRACKER_STATE_DIR;
      else process.env.REVIEW_TRACKER_STATE_DIR = savedState;
    }
    return { code, out, reads };
  };

  await t.test("(m) the target's gitdir is spelled <d>/link/../gd: the import follows the native file, never the lexical one, and reads no declared secret", (u) => {
    const f = fixture();
    u.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
    // <root>/link -> <root>/elsewhere/deep, so link/../gd is <root>/elsewhere/gd natively and <root>/gd lexically (which is absent)
    const deep = path.join(f.root, "elsewhere", "deep");
    fs.mkdirSync(deep, { recursive: true });
    fs.symlinkSync(deep, path.join(f.root, "link"));
    const nativeGd = path.join(f.root, "elsewhere", "gd");
    const lexicalGd = path.join(f.root, "gd");
    fs.renameSync(path.join(f.target, ".git"), nativeGd);
    fs.writeFileSync(path.join(f.target, ".git"), `gitdir: ${path.join(f.root, "link")}${path.sep}..${path.sep}gd\n`);
    assert.equal(fs.existsSync(lexicalGd), false, "the lexical spelling names nothing");
    // the path git reports is the native one: it holds no ".." component
    const reported = git(f.target, "rev-parse", "--git-path", "info/exclude").trim();
    assert.equal(reported.split(path.sep).includes(".."), false, reported);
    assert.equal(fs.realpathSync(path.dirname(path.dirname(reported))), fs.realpathSync(nativeGd));
    const nativeExclude = path.join(nativeGd, "info", "exclude");
    const secret = path.join(f.source, "sdir", "exclude");
    fs.mkdirSync(path.dirname(secret));
    fs.writeFileSync(secret, "SECRET=1\n");
    fs.writeFileSync(path.join(f.source, RECIPE_DIR, RECIPE_FILE), JSON.stringify(recipeFor({ secret_files: ["sdir/exclude"] })));

    // (m1) the native exclude is a plain file of the target: the import proceeds and writes it, not anything at the lexical spelling
    const ok = importCountingReads(f, secret);
    assert.equal(ok.code, 0, ok.out);
    assert.equal(ok.reads, 0, "the secret file was read");
    assert.equal(fs.existsSync(lexicalGd), false, "nothing was written at the lexical spelling");
    assert.match(fs.readFileSync(nativeExclude, "utf8"), new RegExp(`^/${RECIPE_DIR}/$`, "m"));
    fs.rmSync(path.join(f.target, RECIPE_DIR), { recursive: true });

    // (m2) the native gitdir's info is a symlink into the source directory holding the declared secret `exclude`: refused unread
    fs.rmSync(path.join(nativeGd, "info"), { recursive: true });
    fs.symlinkSync(path.dirname(secret), path.join(nativeGd, "info"));
    const refused = importCountingReads(f, secret);
    assert.equal(refused.code, 1, refused.out);
    assert.equal(refused.reads, 0, "the secret file was read");
    assert.doesNotMatch(refused.out, /SECRET=1/);
    assert.equal(fs.existsSync(lexicalGd), false, "nothing was written at the lexical spelling");
    assert.equal(stateOf(f.targetRecipe).kind, "absent", refused.out);
    assert.equal(fs.readFileSync(secret, "utf8"), "SECRET=1\n", "the secret file is untouched");
  });

  // Step 1 (item 3) and P-5.3: a `secret_files` entry is never resolved, opened or stat'ed in the source. The import therefore
  // does not compare the target's exclude with a declared secret by identity; the rule that protects the source is the
  // inside-the-source rule on the exclude, which (l) and (k) pin. These two cases are declared secrets the exclude only reaches
  // outside the checkout or through a link of the source: the exclude read is the target's own file, so the import proceeds, and
  // no fs call names a path at or under the declared entry.
  const importSpyingEntry = (f, entryPath) => {
    const calls = [];
    const restore = [];
    const under = (v) => {
      const s = v instanceof URL ? v.pathname : typeof v === "string" ? v : null;
      return s !== null && (path.resolve(s) === entryPath || path.resolve(s).startsWith(entryPath + path.sep));
    };
    const wrap = (obj, name, label) => {
      const orig = obj[name];
      obj[name] = function (...args) {
        if (args.some(under)) calls.push(`${label} ${args.filter(under).join(" ")}`);
        return orig.apply(this, args);
      };
      restore.push(() => { obj[name] = orig; });
    };
    // realpathSync.native first, on the original function; the wrapper of realpathSync then keeps the wrapped .native
    wrap(fs.realpathSync, "native", "realpathSync.native");
    const nativeWrapped = fs.realpathSync.native;
    for (const n of ["statSync", "lstatSync", "readFileSync", "readlinkSync", "openSync", "accessSync", "existsSync", "realpathSync", "readdirSync", "opendirSync", "copyFileSync"]) wrap(fs, n, n);
    fs.realpathSync.native = nativeWrapped;
    let out = "";
    const sink = { write: (x) => { out += x; } };
    let code;
    const savedState = process.env.REVIEW_TRACKER_STATE_DIR;
    process.env.REVIEW_TRACKER_STATE_DIR = f.state;
    try {
      code = importEnvironment({ argv: [f.target, "--from", f.source], stdout: sink, stderr: sink, env: process.env });
    } finally {
      for (const r of restore.reverse()) r();
      if (savedState === undefined) delete process.env.REVIEW_TRACKER_STATE_DIR;
      else process.env.REVIEW_TRACKER_STATE_DIR = savedState;
    }
    return { code, out, calls };
  };

  await t.test("(n) a declared secret reached through a link of the source to a directory outside the checkout: the target's own exclude there is read, nothing under the declared entry is touched", (u) => {
    const f = fixture();
    u.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
    const outside = path.join(f.root, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "exclude"), "# target exclude\n");
    fs.symlinkSync(outside, path.join(f.source, "keys"));
    fs.writeFileSync(path.join(f.source, RECIPE_DIR, RECIPE_FILE), JSON.stringify(recipeFor({ secret_files: ["keys/exclude"] })));
    fs.rmSync(path.join(f.target, ".git", "info"), { recursive: true });
    fs.symlinkSync(outside, path.join(f.target, ".git", "info"));
    const r = importSpyingEntry(f, path.join(f.source, "keys", "exclude"));
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.calls, [], "an fs call named the declared secret entry");
    assert.match(fs.readFileSync(path.join(outside, "exclude"), "utf8"), /^# target exclude\n/, "the exclude is the target's own file, updated in place");
  });

  await t.test("(o) a declared secret whose last component is a symlink to the target's exclude: the exclude is the target's own file, the import proceeds, nothing under the declared entry is touched", (u) => {
    const f = fixture();
    u.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
    fs.writeFileSync(f.targetExclude, "# target exclude\n");
    fs.symlinkSync(f.targetExclude, path.join(f.source, "secret-link"));
    fs.writeFileSync(path.join(f.source, RECIPE_DIR, RECIPE_FILE), JSON.stringify(recipeFor({ secret_files: ["secret-link"] })));
    const r = importSpyingEntry(f, path.join(f.source, "secret-link"));
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.calls, [], "an fs call named the declared secret entry");
    assert.match(fs.readFileSync(f.targetExclude, "utf8"), /^# target exclude\n/);
    assert.equal(stateOf(f.targetRecipe).kind, "file", r.out);
  });

  await t.test("(h) as (d) with the link text spelling the target directory in upper case", (u) => {
    const f = fixture();
    u.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
    const upper = path.join(f.root, "TARGET", ".git", "info", "exclude");
    dangle(f, upper);
    // a case-insensitive volume names the target's own exclude; a case-sensitive one names a path that never exists
    const aliased = fs.existsSync(path.join(f.root, "TARGET"));
    const said = run(f, { refused: aliased });
    if (!aliased) assert.equal(stateOf(f.targetRecipe).kind, "file", said);
  });

  await t.test("control: an ordinary clone imports and the source stays as it was", (u) => {
    const f = fixture();
    u.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
    const said = run(f, { refused: false });
    assert.equal(stateOf(f.targetRecipe).kind, "file", said);
  });
});
