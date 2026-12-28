// Adversarial tests. Each builds a tiny repository, records a receipt at one commit,
// changes something, and asserts what `check` says at the next.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeReceipt } from "../lib/make.mjs";
import { checkReceipt } from "../lib/check.mjs";

const CLI = fileURLToPath(new URL("../receipt.mjs", import.meta.url));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rcpt-test-")));
const workdir = path.join(base, "work");
const keyFile = path.join(base, "key.pem");
const pubKeyFile = path.join(base, "pub.pem");

before(() => {
  fs.mkdirSync(workdir);
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  fs.writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }));
  fs.writeFileSync(pubKeyFile, publicKey.export({ type: "spki", format: "pem" }));
});
after(() => fs.rmSync(base, { recursive: true, force: true }));

let n = 0;
function fixture(files) {
  const repo = path.join(base, `repo${++n}`);
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" }).trim();
  g("init", "-q");
  const commit = (changes = {}) => {
    for (const [p, v] of Object.entries(changes)) {
      const f = path.join(repo, p);
      if (v === null) { fs.rmSync(f); continue; }
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (typeof v === "object" && v.link) { fs.rmSync(f, { force: true }); fs.symlinkSync(v.link, f); }
      else if (typeof v === "object" && v.mode) fs.chmodSync(f, v.mode);
      else if (typeof v === "object" && v.gitlink) { g("update-index", "--add", "--cacheinfo", `160000,${v.gitlink},${p}`); fs.mkdirSync(f, { recursive: true }); }
      else fs.writeFileSync(f, v);
    }
    g("add", "-A");
    g("commit", "-qm", "c", "--allow-empty");
    return g("rev-parse", "HEAD");
  };
  const first = commit(files);
  return { repo, commit, first, g };
}

async function record(fx, cmd, opts = {}) {
  const r = await makeReceipt({ repo: fx.repo, commit: fx.first, cmd, keyFile, workdir, timeoutMs: 60000, ...opts });
  return r;
}
const check = (fx, commit, receipt, opts = {}) => checkReceipt({ repo: fx.repo, commit, receipt, pubKeyFile, ...opts });
const node = (src) => ["node", "-e", src];

async function scenario(files, cmd, opts) {
  const fx = fixture(files);
  const made = await record(fx, cmd, opts);
  assert.equal(made.run.exit, 0, made.output);
  assert.deepEqual(made.receipt.notReusable, []);
  assert.equal(check(fx, fx.first, made.receipt, opts).valid, true, check(fx, fx.first, made.receipt, opts).reason);
  const unrelated = fx.commit({ "unrelated/zzz.txt": `u${n}` });
  return { fx, ...made, unrelated };
}
function invalid(result, p, kind) {
  assert.equal(result.valid, false, "expected invalid");
  if (p !== undefined) assert.equal(result.path, p, result.reason);
  if (kind) assert.match(result.reason, kind);
}

describe("signature and format", () => {
  let fx, receipt;
  before(async () => ({ fx, receipt } = await scenario({ "a.js": "process.exit(0)" }, ["node", "a.js"])));
  test("edited receipt, any field", () => {
    for (const edit of [
      (r) => { r.exit = 1; },
      (r) => { delete r.repo["a.js"]; },
      (r) => { r.commit = "0".repeat(40); },
      (r) => { r.reusable = true; r.extra = 1; },
      (r) => { delete r.sig; },
      (r) => { r.sig = Buffer.alloc(64).toString("base64"); },
    ]) {
      const r = structuredClone(receipt);
      edit(r);
      invalid(check(fx, fx.first, r), null, /bad signature/);
    }
  });
  test("another key, garbage, unknown commit, different command", () => {
    const other = path.join(base, "other.pub");
    fs.writeFileSync(other, crypto.generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }));
    invalid(checkReceipt({ repo: fx.repo, commit: fx.first, receipt, pubKeyFile: other }), null, /bad signature/);
    for (const bad of [null, [], "x", {}]) invalid(check(fx, fx.first, bad));
    invalid(check(fx, "f".repeat(40), receipt), null, /error/);
    invalid(check(fx, fx.first, receipt, { command: ["node", "b.js"] }), null, /different command/);
  });
});

describe("repository changes", () => {
  test("unrelated change stays valid; changed test file and changed source do not", async () => {
    const { fx, receipt, unrelated } = await scenario(
      { "t.js": "require('./src/s.js')", "src/s.js": "module.exports=1" }, ["node", "t.js"]);
    assert.equal(check(fx, unrelated, receipt).valid, true);
    invalid(check(fx, fx.commit({ "t.js": "require('./src/s.js') // x" }), receipt), "t.js");
    fx.g("revert", "--no-edit", "HEAD");
    invalid(check(fx, fx.commit({ "src/s.js": "module.exports=2" }), receipt), "src/s.js");
  });
  test("new file that shadows an import", async () => {
    const { fx, receipt } = await scenario(
      { "d/t.js": "require('./x'); require('pkg')", "d/x.js": "", "node_modules/pkg/index.js": "" }, ["node", "d/t.js"]);
    invalid(check(fx, fx.commit({ "d/x": "throw 1" }), receipt), "d/x", /absent -> file/);
    fx.g("revert", "--no-edit", "HEAD");
    invalid(check(fx, fx.commit({ "d/node_modules/pkg/index.js": "throw 1" }), receipt), "d/node_modules", /absent -> dir/);
  });
  test("new file in a directory the test lists, by fs and by shell glob", async () => {
    for (const cmd of [node("require('fs').readdirSync('g')"), ["sh", "-c", "for f in g/*.txt; do cat $f; done"]]) {
      const { fx, receipt } = await scenario({ "g/a.txt": "a" }, cmd);
      const r = check(fx, fx.commit({ "g/b.txt": "b" }), receipt);
      invalid(r, "g", /listing/);
      assert.match(r.reason, /\+b\.txt/);
    }
  });
  test("deleted file", async () => {
    const { fx, receipt } = await scenario({ "a.txt": "a", "t.js": "require('fs').readFileSync('a.txt')" }, ["node", "t.js"]);
    invalid(check(fx, fx.commit({ "a.txt": null }), receipt), "a.txt", /file -> absent/);
  });
  test("symlink retargeted to identical content, and '..' through a symlinked directory", async () => {
    const { fx, receipt } = await scenario(
      { "one/sub/k": "k", "one/v": "same", "two/v": "same", l: { link: "one/v" }, d: { link: "one/sub" } },
      ["sh", "-c", "cat l d/../v"]);
    assert.ok(receipt.repo["one/v"] && receipt.repo.l.startsWith("symlink"));
    invalid(check(fx, fx.commit({ l: { link: "two/v" } }), receipt), "l");
    fx.g("revert", "--no-edit", "HEAD");
    invalid(check(fx, fx.commit({ "one/v": "other" }), receipt), "one/v");
  });
  test("file mode change", async () => {
    const { fx, receipt } = await scenario({ "a.sh": "echo" }, ["sh", "-c", "test ! -x a.sh"]);
    invalid(check(fx, fx.commit({ "a.sh": { mode: 0o755 } }), receipt), "a.sh");
  });
  test("submodule pointer", async () => {
    const { fx, receipt } = await scenario(
      { sub: { gitlink: "1".repeat(40) } }, ["sh", "-c", "test ! -e sub/file"]);
    invalid(check(fx, fx.commit({ sub: { gitlink: "2".repeat(40) } }), receipt), "sub/file", /in-submodule/);
  });
  test("changed or added lockfile", async () => {
    const { fx, receipt } = await scenario({ "package-lock.json": "{}", "t.js": "" }, ["node", "t.js"]);
    invalid(check(fx, fx.commit({ "package-lock.json": '{"v":2}' }), receipt), "package-lock.json", /pinned/);
    fx.g("revert", "--no-edit", "HEAD");
    invalid(check(fx, fx.commit({ "x/yarn.lock": "" }), receipt), "x/yarn.lock", /pinned/);
  });
});

describe("how the file is reached", () => {
  test("subprocess that chdirs and reads with relative paths", async () => {
    const { fx, receipt } = await scenario(
      { "d/e/f.txt": "1" },
      node("require('child_process').execFileSync('sh',['-c','cd d && test -e e/no || (cd e && cat f.txt)'])"));
    invalid(check(fx, fx.commit({ "d/e/no": "" }), receipt), "d/e/no");
    fx.g("revert", "--no-edit", "HEAD");
    invalid(check(fx, fx.commit({ "d/e/f.txt": "2" }), receipt), "d/e/f.txt");
  });
  test("mmap", async () => {
    const { fx, receipt } = await scenario({ "m.bin": "abc" }, ["python3", "-I", "-B", "-c",
      "import mmap;f=open('m.bin','rb');assert mmap.mmap(f.fileno(),0,prot=mmap.PROT_READ)[:]==b'abc'"]);
    invalid(check(fx, fx.commit({ "m.bin": "abd" }), receipt), "m.bin");
  });
  test("openat2 with a directory descriptor", async () => {
    const py = [
      "import ctypes,os,struct",
      "d=os.open('o',os.O_PATH)",
      "how=struct.pack('QQQ',0,0,0)",
      "libc=ctypes.CDLL(None,use_errno=True)",
      "fd=libc.syscall(437,d,b'f',how,24)",
      "assert fd>=0 and os.read(fd,9)==b'1'",
      "assert libc.syscall(437,d,b'missing',how,24)<0",
    ].join("\n");
    const { fx, receipt } = await scenario({ "o/f": "1" }, ["python3", "-I", "-B", "-c", py]);
    invalid(check(fx, fx.commit({ "o/f": "2" }), receipt), "o/f");
    fx.g("revert", "--no-edit", "HEAD");
    invalid(check(fx, fx.commit({ "o/missing": "" }), receipt), "o/missing");
  });
  test("lookups through a link the run makes and then removes", async () => {
    const { fx, receipt } = await scenario({ "d/a": "" },
      ["sh", "-c", 'ln -s "$PWD/d" "$TMPDIR/l" && test ! -e "$TMPDIR/l/b" && rm "$TMPDIR/l"']);
    invalid(check(fx, fx.commit({ "d/b": "" }), receipt), "d/b");
  });
  test("script and binary interpreters that only the kernel opens", async () => {
    const interp = path.join(base, "interp");
    fs.writeFileSync(interp, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const fx = fixture({ "s.sh": `#!${interp}\n` });
    fs.chmodSync(path.join(fx.repo, "s.sh"), 0o755);
    fx.first = fx.commit();
    const { receipt } = await record(fx, ["./s.sh"]);
    assert.deepEqual(receipt.notReusable, []);
    assert.ok(receipt.ext[interp], "script interpreter recorded");
    assert.ok(Object.keys(receipt.ext).some((k) => /ld-linux/.test(k)), "ELF loader recorded");
    fs.writeFileSync(interp, "#!/bin/sh\nexit 1\n");
    invalid(check(fx, fx.first, receipt), interp);
  });
  test("lookups through /proc links are refused", async () => {
    const { receipt } = await record(fixture({ a: "" }), ["sh", "-c", "test ! -e /proc/self/cwd/b"]);
    assert.match(receipt.notReusable.join(), /through \/proc/);
  });
  test("a test that reads git state is never reusable", async () => {
    for (const cmd of [["git", "rev-parse", "HEAD"], ["git", "status", "--porcelain"], ["sh", "-c", "cat .git"]]) {
      const fx = fixture({ a: "" });
      const { receipt } = await record(fx, cmd);
      assert.equal(receipt.reusable, false, cmd.join(" "));
      assert.match(receipt.notReusable.join(), /git/);
      invalid(check(fx, fx.first, receipt), null, /not reusable/);
    }
  });
});

describe("how outcomes are produced", () => {
  test("the command is not PID 1 of its namespace", async () => {
    await scenario({ a: "" }, node("if(process.pid===1)process.exit(1)"));
  });
  test("a file copy (sendfile) records its source", async () => {
    const { fx, receipt } = await scenario({ a: "1" }, node("require('fs').copyFileSync('a',require('os').tmpdir()+'/b')"));
    invalid(check(fx, fx.commit({ a: "2" }), receipt), "a");
  });
});

describe("outside the repository", () => {
  test("environment change; unlisted variables never reach the command", async () => {
    process.env.RCPT_FOO = "1";
    process.env.RCPT_HIDDEN = "1";
    const { fx, receipt } = await scenario({ a: "" },
      node("if(process.env.RCPT_FOO!=='1'||process.env.RCPT_HIDDEN||process.env.RECEIPT_KEY||process.env.NODE_TEST_CONTEXT)process.exit(1)"),
      { passEnv: ["RCPT_FOO"] });
    process.env.RCPT_FOO = "2";
    invalid(check(fx, fx.first, receipt), "RCPT_FOO", /environment/);
    delete process.env.RCPT_FOO;
    invalid(check(fx, fx.first, receipt), "RCPT_FOO", /environment/);
  });
  test("external file, external listing and dependency directory", async () => {
    const out = path.join(base, "toolchain");
    const deps = path.join(base, "node_modules_src");
    for (const d of [out, path.join(deps, "p")]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(out, "cfg"), "1");
    fs.writeFileSync(path.join(deps, "p/index.js"), "module.exports=1");
    const opts = { deps: [{ rel: "node_modules", src: deps }] };
    const { fx, receipt } = await scenario({ "t.js": `require('p');require('fs').readFileSync('${out}/cfg');require('fs').readdirSync('${out}')` }, ["node", "t.js"], opts);
    fs.writeFileSync(path.join(deps, "p/index.js"), "module.exports=2");
    invalid(check(fx, fx.first, receipt, opts), "$WT/node_modules/p/index.js", /external/);
    fs.writeFileSync(path.join(deps, "p/index.js"), "module.exports=1");
    invalid(check(fx, fx.first, receipt), "node_modules", /not supplied/);
    fs.writeFileSync(path.join(out, "new"), "");
    invalid(check(fx, fx.first, receipt, opts), out, /external-listing/);
    fs.rmSync(path.join(out, "new"));
    fs.writeFileSync(path.join(out, "cfg"), "2");
    invalid(check(fx, fx.first, receipt, opts), `${out}/cfg`);
  });
  test("network, writes into the checkout or outside, and the signing key are refused", async () => {
    const cases = {
      "external network": node("require('net').connect(80,'192.0.2.1').on('error',()=>{})"),
      "into the checkout": node("require('fs').writeFileSync('w','1')"),
      "outside the sandbox": node(`require('fs').writeFileSync('${base}/side','1')`),
      "signing key": node(`require('fs').readFileSync('${keyFile}')`),
    };
    for (const [why, cmd] of Object.entries(cases)) {
      const { receipt } = await record(fixture({ a: "" }), cmd);
      assert.equal(receipt.reusable, false, why);
      assert.match(receipt.notReusable.join(), new RegExp(why), why);
    }
  });
  test("writes to TMPDIR and HOME and loopback inside the isolated namespace are fine", async () => {
    const src = "const fs=require('fs'),os=require('os');const d=fs.mkdtempSync(os.tmpdir()+'/x');fs.writeFileSync(d+'/f','1');fs.readFileSync(d+'/f');"
      + "fs.writeFileSync(os.homedir()+'/h','1');const s=require('http').createServer((q,r)=>r.end()).listen(0,'127.0.0.1',()=>fetch('http://127.0.0.1:'+s.address().port).then(()=>s.close()))";
    const { receipt } = await scenario({ a: "" }, node(src));
    assert.equal(receipt.observed.network, "loopback");
  });
});

describe("known holes: these say valid although the outcome can differ", () => {
  test("a clock read through the vDSO leaves no trace", async () => {
    const { receipt } = await scenario({ a: "" }, node("if(Date.now()<0)process.exit(1)"));
    assert.equal(receipt.reusable, true);
  });
  test("randomness", async () => {
    const { receipt } = await scenario({ a: "" }, node("Math.random()"));
    assert.equal(receipt.reusable, true);
  });
});

test("command line: make, check, exit codes, failed run", () => {
  const fx = fixture({ "f.js": "process.exit(1)" });
  const out = path.join(base, "r.json");
  const env = { ...process.env, RECEIPT_KEY_FILE: keyFile, RECEIPT_PUBKEY_FILE: pubKeyFile };
  const run = (...a) => spawnSync("node", [CLI, ...a], { env, encoding: "utf8" });
  assert.equal(run("make", "--repo", fx.repo, "--commit", "HEAD", "--workdir", workdir, "--out", out, "--", "node", "f.js").status, 3);
  const bad = run("check", "--repo", fx.repo, "--commit", "HEAD", out);
  assert.equal(bad.status, 3, bad.stdout);
  fx.commit({ "f.js": "" });
  assert.match(run("check", "--repo", fx.repo, "--commit", "HEAD", out).stdout, /^invalid: repo changed .*: f\.js/);
  assert.equal(run("check", "--repo", fx.repo).status, 2);
});
