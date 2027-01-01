import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildImportGraph, exportFingerprint, reachableTests, sourceFilesAt, transitiveClosure } from "../server/reachability.mjs";
import { COMPANION_ROOT, cleanChildEnv, initGitRepo, putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, makeWorkspace, read, runtimeFor, write } from "./helpers/realign.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-reachability-");
putRealGitFirstOnPath();

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);

const CLI = path.resolve(COMPANION_ROOT, "_shared", "../../bin/reachable-tests.mjs");
const runCli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: cleanChildEnv() });

let repos = 0;
const newRepo = (files) => initGitRepo(path.join(T.root, `repo-${++repos}`), files);
const inFolder = (folder, files) => Object.fromEntries(Object.entries(files).map(([file, text]) => [`${folder}/${file}`, text]));

// ---- P-5.1: which tests a change reaches

const PROJECTS = {
  js: {
    files: {
      "src/cart.js": "export const cart = 1;\n",
      "src/total.js": 'import { cart } from "./cart.js";\nexport const total = cart;\n',
      "src/report.js": 'const { total } = require("./total");\nmodule.exports = total;\n',
      "src/cart.test.js": "test();\n",
      "src/cart.spec.js": "test();\n",
      "src/other.test.js": "test();\n",
      "test/cart.test.js": 'import { cart } from "../src/cart.js";\n',
      "test/total.test.js": 'import { total } from "../src/total.js";\n',
      "test/report.test.js": 'import report from "../src/report.js";\n',
    },
    changed: "src/cart.js",
    direct: ["src/cart.spec.js", "src/cart.test.js", "test/cart.test.js"],
    transitive: ["test/report.test.js", "test/total.test.js"],
  },
  ts: {
    files: {
      "src/cart/index.ts": "export const cart = 1;\n",
      "src/total.ts": 'import { cart } from "./cart";\nexport const total = cart;\n',
      "test/total.test.ts": 'import { total } from "../src/total.js";\n',
    },
    changed: "src/cart/index.ts",
    direct: [],
    transitive: ["test/total.test.ts"],
  },
  py: {
    files: {
      "shop/__init__.py": "",
      "shop/cart.py": "CART = 1\n",
      "shop/total.py": "from .cart import CART\n",
      "shop/test_cart.py": "def test_cart(): pass\n",
      "tests/test_direct.py": "from shop import cart\n",
      "tests/test_total.py": "import shop.total\n",
    },
    changed: "shop/cart.py",
    direct: ["shop/test_cart.py", "tests/test_direct.py"],
    transitive: ["tests/test_total.py"],
  },
  go: {
    files: {
      "go.mod": "module example.com/shop\n",
      "cart/cart.go": "package cart\n",
      "cart/cart_test.go": "package cart\n",
      "total/total.go": 'package total\nimport "example.com/shop/cart"\n',
      "total/total_test.go": "package total\n",
      "other/other_test.go": "package other\n",
    },
    changed: "cart/cart.go",
    direct: ["cart/cart_test.go"],
    transitive: ["total/total_test.go"],
  },
  php: {
    files: {
      "composer.json": '{"autoload":{"psr-4":{"Shop\\\\":"src/"}},"autoload-dev":{"psr-4":{"Shop\\\\Tests\\\\":["tests/"]}}}',
      "src/Cart.php": "<?php\nnamespace Shop;\nclass Cart {}\n",
      "src/Total.php": "<?php\nnamespace Shop;\nclass Total { function of() { return new Cart(); } }\n",
      "tests/CartTest.php": "<?php\nnamespace Shop\\Tests;\nuse Shop\\Cart;\n",
      "tests/TotalTest.php": "<?php\nnamespace Shop\\Tests;\nuse Shop\\Total;\n",
    },
    changed: "src/Cart.php",
    direct: ["tests/CartTest.php"],
    transitive: ["tests/TotalTest.php"],
  },
  rs: {
    files: {
      "Cargo.toml": '[package]\nname = "my-shop"\n',
      "src/lib.rs": "pub mod cart;\n",
      "src/cart.rs": "pub fn cart() {}\n",
      "tests/direct.rs": "use my_shop::cart::cart;\n",
      "tests/whole.rs": "use my_shop::*;\n",
    },
    changed: "src/cart.rs",
    direct: ["tests/direct.rs"],
    transitive: ["tests/whole.rs"],
  },
};

const polyglot = newRepo(Object.assign({}, ...Object.entries(PROJECTS).map(([name, { files }]) => inFolder(name, files))));

const linkToPolyglot = path.join(T.root, "link-to-polyglot");
fs.symlinkSync(polyglot.dir, linkToPolyglot);

for (const [name, { changed, direct, transitive }] of Object.entries(PROJECTS)) {
  test(`P-5.1 a change in ${name} reaches the tests that import it, directly and through other files`, () => {
    const under = (files) => files.map((file) => `${name}/${file}`);
    const found = reachableTests({ repo: polyglot.dir, changedFiles: [`./${name}/${changed}`] });
    assert.deepEqual(found.direct, under(direct));
    assert.deepEqual(found.transitive, under(transitive));
    assert.deepEqual(found.tests, under([...direct, ...transitive].sort()));
    assert.equal(found.fallback_all, false);
    assert.equal(found.fallback_reason, null);
    assert.match(found.graph_sha256, /^[0-9a-f]{64}$/);
    assert.equal(found.graph_sha256, buildImportGraph(polyglot.dir, { ref: "HEAD" }).graph_sha256);

    for (const root of ["", `${polyglot.dir}/`, `${linkToPolyglot}/`]) {
      const ran = runCli("--repo", path.join(polyglot.dir, name), "--changed", `${root}${name}/${changed}, `, "--json");
      assert.deepEqual(JSON.parse(ran.stdout), found, ran.stderr);
    }
  });
}

const form = (file, text, targets, { others = [], fixed = {} } = {}) => ({ file, text, targets, others, fixed });
const EXTENSIONS = [".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".json"];
const COMPOSER = { "composer.json": '{"autoload":{"psr-4":{"App\\\\":"src"}}}' };
const CARGO = { "Cargo.toml": '[package]\nauthors = ["x"]\nname = "pkg@@"\n[lib]\nname = "shop@@"\n' };
const GO_MODULE = { "go.mod": "module ex.com/m@@\n" };
// A `@@` stands for the number of the form, so that no two forms share a module.
const IMPORT_FORMS = [
  form("a.js", 'import m from "./m.js";', ["m.js"]),
  form("a.js", "import './m.js'", ["m.js"]),
  form("a.js", 'import {\n  a,\n  "b-c" as d,\n} from "./m.js";', ["m.js"]),
  form("a.js", 'export { a as b } from "./m.js";', ["m.js"]),
  form("a.js", 'export * from "./m.js";', ["m.js"]),
  form("a.js", 'import("./m.js");', ["m.js"]),
  form("a.js", 'import("./m.js", { with: {} });', ["m.js"]),
  form("a.js", 'const m = require( "./m.js" );', ["m.js"]),
  form("a.js", 'module.exports = { ...require("./m.js") };\nconst all = [...require("./n.js"), ...(await import("./o.js")), ...import("./p.js")];', ["m.js", "n.js", "o.js", "p.js"]),
  form("a.ts", 'import type { M } from "./m.js";', ["m.ts"]),
  form("a.ts", 'import m = require("./m.js");', ["m.ts"]),
  form("a.js", 'import "./m.js?v=1";\nimport "./n.js#x";', ["m.js", "n.js"]),
  form("a.js", 'import "./m.js";\nimport ".";\nimport "./lib/";', ["index.js", "lib/index.js", "m.js"]),
  form("lib/a.js", 'import "..";', ["index.js"]),
  form("a.js", '/* 日本 🙂 */ const é = "🙂"; import "./é.js";', ["é.js"]),
  form("a.js", "import \"./it's.js\";", ["it's.js"]),
  ...EXTENSIONS.flatMap((extension) => [form("a.js", 'import "./m";', [`m${extension}`]), form("a.js", 'import "./m";', [`m/index${extension}`])]),
  ...[["js", "ts"], ["js", "tsx"], ["jsx", "tsx"], ["mjs", "mts"], ["cjs", "cts"]].map(([named, source]) => form("a.ts", `import "./m.${named}";`, [`m.${source}`])),
  form("a.ts", [
    '// import "./m.js"', '/* require("./m.js") */', 'const a = `import "./m.js"`;', "const b = 'require(\"./m.js\")';",
    'x.require("./m.js");', 'import "m.js";', 'import "../../m.js";', 'type T = { a: typeof import("./m.js") };', 'interface I extends A<typeof import("./m.js")> { a: 1 }',
  ].join("\n"), [], { others: ["m.js"] }),
  form("x.py", "import a.b as y, c", ["a/__init__.py", "a/b.py", "c.py"]),
  form("x.py", "import os; import c", ["__init__.py", "c/__init__.py"]),
  form("x.py", "from a import (\n  b,\n  c as d,\n)", ["a/b.py", "a/c/__init__.py"]),
  form("x.py", "from a import b, \\\n  c", ["a/b.py", "a/c.py"]),
  form("p/x.py", "from . import b", ["p/b.py"]),
  form("p/s/x.py", "from ..q.r import b", ["p/__init__.py", "p/q/r.py"]),
  form("tests/x.py", "import m", ["src/m.py"]),
  form("tests/x.py", "import m", ["tests/m.py"]),
  form("x.py", '"""\nimport m\n"""\n# import m\nimportant = 1', [], { others: ["m.py"] }),
  form("a/a.go", 'package a\nimport (\n  "fmt"\n  x "ex.com/m@@/b" // "ex.com/m@@/c"\n  _ `ex.com/m@@`\n)', ["b/b.go", "root.go"],
    { others: ["b/b_test.go", "b/b.txt", "c/c.go", "a/a_test.go"], fixed: GO_MODULE }),
  form("a/a_test.go", "package a", ["a/a.go", "a/help_test.go"]),
  form("a/a.go", 'package a\nimport "ex.com/m@@od/b"\nvar s = `\nimport "ex.com/m@@/b"\n`', [], { others: ["b/b.go", "od/b/b.go"], fixed: GO_MODULE }),
  form("sub/a.php", "<?php\nrequire_once 'b.php';\ninclude('lib/c.php');", ["b.php", "sub/lib/c.php"]),
  form("sub/a.php", "<?php\nrequire __DIR__ . '/b.php';\nrequire dirname(__DIR__) . \"/c.php\";", ["c.php", "sub/b.php"], { others: ["b.php"] }),
  form("a.php", "<?php\n// require 'b.php';\n$a = \"require 'b.php';\"; $x->include('b.php');", [], { others: ["b.php"] }),
  form("a.php", "<?php\nuse App\\{One, Sub\\Two as Deux};\nuse function App\\three;\nuse App\\Sub as S;\n\\App\\Four::x(); new S\\Five();",
    ["src/Four.php", "src/One.php", "src/Sub/Five.php", "src/Sub/Two.php", "src/three.php"], { others: ["src/Six.php"], fixed: COMPOSER }),
  form("a.rs", "mod b;\nmod c;\nmod d { }", ["a/c/mod.rs", "b.rs"], { others: ["d.rs"] }),
  form("src/a.rs", "use crate::b::{c, d};", ["src/b/mod.rs", "src/main.rs"], { fixed: CARGO }),
  form("src/a.rs", "fn f() { super::b::c::go() }", ["src/b/c.rs", "src/lib.rs"], { fixed: CARGO }),
  form("src/a.rs", "use self::b;\n// shop@@::c", ["src/lib.rs"], { others: ["src/c.rs"], fixed: CARGO }),
  form("tests/a.rs", "use shop@@::b;\nuse std::c;", ["src/b.rs", "src/lib.rs"], { others: ["src/c.rs"], fixed: CARGO }),
  form("tests/a.rs", "use pkg@@::b;", ["src/b.rs", "src/lib.rs"], { fixed: CARGO }),
  form("tests/a.rs", "pub use shop@@::{\n  b::{self as z, c::{X, Y as W}},\n  d as e,\n};\nuse ::{shop@@::f, std::g};", ["src/b.rs", "src/b/c.rs", "src/d.rs", "src/f.rs", "src/lib.rs"],
    { others: ["src/c.rs", "src/e.rs", "src/g.rs", "src/z.rs"], fixed: CARGO }),
  form("tests/a.rs", '#[cfg(test)]\nmod t {\n  // shop@@::c\n  const S: &str = "shop@@::d";\n  use shop@@::b;\n}', ["src/b.rs", "src/lib.rs"],
    { others: ["src/c.rs", "src/d.rs"], fixed: CARGO }),
];

test("P-5.1 each form of a static import is read, and no comment, string or type body is", () => {
  const { dir } = newRepo(Object.assign({}, ...IMPORT_FORMS.map(({ file, text, targets, others, fixed }, index) =>
    inFolder(`form-${index}`, Object.fromEntries([...[...targets, ...others].map((name) => [name, ""]), ...Object.entries({ ...fixed, [file]: `${text}\n` })]
      .map(([name, held]) => [name, held.replaceAll("@@", index)]))))));
  const { forward } = buildImportGraph(dir);
  for (const [index, { file, text, targets }] of IMPORT_FORMS.entries()) {
    assert.deepEqual(forward.get(`form-${index}/${file}`), targets.map((name) => `form-${index}/${name}`), `${file}: ${text}`);
  }
});

test("P-5.1 without a head, what is committed, staged, unstaged, new or deleted since the base counts, and a head leaves the working tree out", () => {
  const source = (name) => `export const ${name} = 1;\n`;
  const names = ["committed", "staged", "unstaged", "deleted", "moved", "same"];
  const { dir, git, head } = newRepo({
    ".gitignore": "ignored.test.js\n",
    ...Object.fromEntries(names.flatMap((name) => [[`src/${name}.js`, source(name)], [`test/${name}.test.js`, `import "../src/${name}.js";\n`]])),
  });
  git("config", "diff.relative", "true");
  const base = head();
  write(path.join(dir, "src/committed.js"), source("other"));
  git("commit", "-qam", "second");
  write(path.join(dir, "src/staged.js"), source("other"));
  git("rm", "-q", "src/deleted.js");
  git("mv", "src/moved.js", "src/new-place.js");
  git("add", ".");
  write(path.join(dir, "src/staged.js"), source("staged"));
  write(path.join(dir, "src/unstaged.js"), source("other"));
  write(path.join(dir, "test/new.test.js"), 'import "../src/unstaged.js";\n');
  write(path.join(dir, "ignored.test.js"), 'import "./src/unstaged.js";\n');

  const all = ["committed", "deleted", "moved", "new", "staged", "unstaged"].map((name) => `test/${name}.test.js`);
  const found = reachableTests({ repo: path.join(dir, "src"), base });
  assert.deepEqual(found.direct, all);
  assert.deepEqual(found.tests, all);
  assert.deepEqual(found.interface_changed, ["committed", "deleted", "moved", "new-place", "unstaged"].map((name) => `src/${name}.js`));
  assert.deepEqual(reachableTests({ repo: dir }).tests, all.slice(1));
  assert.deepEqual(reachableTests({ repo: dir, base, head: "HEAD" }).tests, ["test/committed.test.js"]);

  const lines = (files) => files.map((file) => `${file}\n`).join("");
  assert.equal(runCli("--repo", dir, "--base", base).stdout, lines(all));
  assert.equal(runCli("--repo", dir, "--base", base, "--head", "HEAD").stdout, lines(["test/committed.test.js"]));
  const onlyNamed = JSON.parse(runCli("--repo", dir, "--changed", "src/unstaged.js", "--json").stdout);
  assert.deepEqual(onlyNamed.direct, ["test/new.test.js", "test/unstaged.test.js"]);
  process.env.GIT_DIR = path.join(polyglot.dir, ".git");
  try {
    assert.deepEqual(reachableTests({ repo: dir, base }), found, "the caller's GIT_DIR names another repository");
  } finally {
    delete process.env.GIT_DIR;
  }
  assert.deepEqual(reachableTests({ repo: dir, changedFiles: [] }).tests, []);

  git("rm", "-q", "test/same.test.js");
  assert.deepEqual(reachableTests({ repo: dir, changedFiles: ["test/same.test.js"] }).tests, [], "a deleted test cannot run");

  git("update-ref", "-d", "HEAD");
  assert.deepEqual(reachableTests({ repo: dir, changedFiles: ["src/unstaged.js"] }).tests, ["test/new.test.js", "test/unstaged.test.js"], "no commit to compare with");
  assert.ok(reachableTests({ repo: dir }).tests.includes("test/new.test.js"), "no commit to compare with");
});

test("P-5.1 a linked file counts as its target, and no link leads out of the repository", () => {
  const outside = path.join(T.root, "outside");
  write(path.join(outside, "far.js"), 'import "./src/cart.js";\n');
  fs.symlinkSync("loop", path.join(outside, "loop"));
  const { dir, git } = newRepo({
    "src/cart.js": "", "folder/far.js": "", "folder/loop/far.js": "", "test/link.test.js": 'import "../src/link.js";\n', "test/far.test.js": 'import "../far.js";\n',
  });
  fs.symlinkSync("cart.js", path.join(dir, "src/link.js"));
  fs.symlinkSync(path.join(outside, "far.js"), path.join(dir, "far.js"));
  fs.rmSync(path.join(dir, "folder"), { recursive: true });
  fs.symlinkSync(outside, path.join(dir, "folder"));
  assert.deepEqual(reachableTests({ repo: dir, changedFiles: ["src/cart.js"] }).tests, ["test/link.test.js"]);
  assert.deepEqual(reachableTests({ repo: dir, changedFiles: ["src/link.js"] }).tests, ["test/link.test.js"]);
  const { files, forward } = buildImportGraph(dir);
  assert.ok(!files.includes("folder/far.js"));
  assert.deepEqual(forward.get("far.js"), []);
  git("add", ".");
  git("update-index", "--add", "--cacheinfo", `160000,${git("rev-parse", "HEAD")},submodule`);
  git("commit", "-qm", "links");
  const committed = buildImportGraph(dir, { ref: "HEAD" });
  assert.deepEqual(committed.forward.get("src/link.js"), ["src/cart.js"]);
  assert.ok(!committed.files.includes("submodule"));
});

test("P-5.1 the CLI refuses a call it cannot read and names what is wrong", () => {
  const refusals = [
    [[], /--repo is missing/],
    [["--repo", polyglot.dir, "--nope"], /--nope/],
    [["--repo", polyglot.dir, "--head", "HEAD"], /--head needs --base/],
    [["--repo", polyglot.dir, "--test-paths", "{"], /--test-paths takes a JSON list/],
    [["--repo", polyglot.dir, "--test-paths", "{}"], /--test-paths takes a JSON list/],
    [["--repo", polyglot.dir, "--test-paths", "[1]"], /--test-paths takes a JSON list/],
    [["--repo", polyglot.dir, "--changed", `${polyglot.dir}-other/py/shop/cart.py`], /-other\/py\/shop\/cart\.py is not in the repository/],
    [["--repo", polyglot.dir, "--changed", "js/src/cart.js,../cart.js"], /^\.\.\/cart\.js is not in the repository/],
  ];
  for (const [args, problem] of refusals) {
    const ran = runCli(...args);
    assert.equal(ran.status, 2, args.join(" "));
    assert.match(ran.stderr, problem);
    assert.match(ran.stderr, /usage: reachable-tests\.mjs/);
  }
  const unknown = runCli("--repo", polyglot.dir, "--base", "no-such-commit");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /git rev-parse failed/);
  assert.doesNotMatch(unknown.stderr, /usage/);
  assert.throws(() => reachableTests({ repo: polyglot.dir, head: "HEAD" }), /needs the base/);
});

// ---- P-5.2: export fingerprints

// Read twice: as JavaScript, and with a type annotation added, which only the reader for TypeScript takes.
const EXPORTS = [
  ["export function f(a, b) { return a; }", ["fn:f:2"]],
  ["export async function f() {}", ["fn:f:0"]],
  ["export function* f({ a, b }, [c, d] = [1, 2], ...rest) {}", ["fn:f:3"]],
  ["export const f = (a, b) => a;", ["fn:f:2"]],
  ["export const f = async (a, b = (1, 2),) => ({ a, b });", ["fn:f:2"]],
  ["export const f = a => a;", ["fn:f:1"]],
  ["export let f = async a => a\nexport var g = function (a, b, c) {}", ["fn:f:1", "fn:g:3"]],
  ["export const f = ((a, b) => a);", ["fn:f:2"]],
  ["export const x = 1, f = (a) => a, C = class {};", ["cls:C", "fn:f:1", "val:x"]],
  ["export const x = wrap((a) => a);\nexport const y = (1 + 2) * 3;\nexport let z;", ["val:x", "val:y", "val:z"]],
  ["const f = (a) => a;\nexport const g = f;", ["val:g"]],
  ["export const s = \"x\"\nconst hidden = 1, other = 2", ["val:s"]],
  ["export const { a, b: c, d: { e = 1 }, ...rest } = x, [g, , h = 2] = y;", ["val:a", "val:c", "val:e", "val:g", "val:h", "val:rest"]],
  ["class C {}\nexport let z;\nexport const { length } = (a) => a;", ["val:length", "val:z"]],
  ["export class C { m(a) {} }", ["cls:C"]],
  ["function f(a) {}\nclass C {}\nconst v = 1;\nexport { f, C as D, v as \"a-b\", unknown };", ["cls:D", "fn:f:1", "val:a-b", "val:unknown"]],
  ["export { a as b, c, default as d } from \"./m\";\nexport { e }from \"./n\";", ["re:b:./m", "re:c:./m", "re:d:./m", "re:e:./n"]],
  ["export * from \"./m\";\nexport * as ns from './n';", ["re:ns:./n", "star:./m"]],
  ["export default function (a, b) {}", ["default:fn:2"]],
  ["export default async function named(a) {}", ["default:fn:1"]],
  ["export default (a, b) => a;", ["default:fn:2"]],
  ["export default class {}", ["default:cls"]],
  ["export default class Named extends Base {}", ["default:cls"]],
  ["export default 1 + 2;", ["default:val"]],
  ["const f = (a, b) => a;\nexport default f;", ["default:fn:2"]],
  ["function f(a) {}\nexport default f\nf(1);", ["default:fn:1"]],
  ["const f = function (a) {};\nexport { f as default };", ["default:fn:1"]],
  ["class C {}\nexport default C;", ["default:cls"]],
  ["const f = (a) => a;\nexport default f(1);", ["default:val"]],
  ["const f = (a) => a;\nexport default (f)(1);", ["default:val"]],
  ["module.exports = function (a, b) {};", ["cjs:default:fn:2"]],
  ["module.exports = class {};", ["cjs:default:cls"]],
  ["const f = (a) => a;\nmodule.exports = f;", ["cjs:default:fn:1"]],
  ["const f = (a) => a;\nmodule.exports = { f, g: (a, b) => a, h(a) {}, async i() {}, get j() { return 1; }, \"k-l\": 1, [m]: 2, ...n };",
    ["cjs:fn:f:1", "cjs:fn:g:2", "cjs:fn:h:1", "cjs:fn:i:0", "cjs:star", "cjs:val:j", "cjs:val:k-l"]],
  ["exports.x = (a) => a;\nmodule.exports.y = 1;\nmodule.exported = 2;", ["cjs:fn:x:1", "cjs:val:y"]],
  ["const s = \"export const no = 1\"; // export const no = 1\n{ const no = 1; }\nexport const é = 1;", ["val:é"]],
  ["const a = 1;", []],
];
const TYPED_EXPORTS = [
  ["export function f<T extends Map<string, number>>(this: Foo<A, B>, a: Map<string, number>, b?: (x: number, y: number) => void): Map<A, B> { }", ["fn:f:3"]],
  ["export const f: Handler<A, B> = <T,>(a: Map<string, T>, b = new Map<string, T>()): Promise<T> => a;", ["fn:f:2"]],
  ["export const f: (a: number, b: number) => void = (a) => {};", ["fn:f:1"]],
  ["export const m = new Map<string, number>(), x: Record<\"a\", B> = {};", ["val:m", "val:x"]],
  ["export const f = ((a, b) => a) as Handler;\nexport const g = ((a) => a) satisfies Handler;", ["fn:f:2", "fn:g:1"]],
  ["export abstract class C {}\nexport declare function f(a: number): void;\nexport declare const v: number;", ["cls:C", "fn:f:1", "val:v"]],
  ["export default abstract class C {}", ["default:cls"]],
  ["const f = (a: number) => a;\nexport default f as Handler;", ["default:fn:1"]],
  ["export enum E { A }\nexport const enum F { A }\nexport namespace N { export const inner = 1; }", ["val:E", "val:F", "val:N"]],
  ["export type T = { a: number };\nconst hidden = 1;\nexport /* of that type */ const shown = 1;", ["val:shown"]],
  ["export interface I { a: number }\nconst hidden = 1;", []],
  ["export interface Cart { items: { id: number }[] }\nexport function total(c: Cart): number { return 1; }", ["fn:total:1"]],
  ["export interface Cart { items: { id: number }[] }\nexport function renamed(c: Cart, rate: number): number { return 1; }", ["fn:renamed:2"]],
  ["declare namespace N { interface I { a: number } type T = { b: number } }\nexport const shown = 1;", ["val:shown"]],
  ["export type { T } from \"./m\";\nexport type * from \"./n\";\nexport { type U, v } from \"./o\";", ["re:T:./m", "re:U:./o", "re:v:./o", "star:./n"]],
  ["function f(a: number) {}\nexport = f;", ["cjs:default:fn:1"]],
];

test("P-5.2 the exports of a script are their names, kinds and parameter counts", () => {
  for (const [source, exports] of EXPORTS) {
    assert.deepEqual(exportFingerprint(source, ".mjs").exports, exports, `parsed: ${source}`);
    assert.deepEqual(exportFingerprint(`${source}\nlet typed: number;`, ".ts").exports, exports, `scanned: ${source}`);
  }
  for (const [source, exports] of TYPED_EXPORTS) assert.deepEqual(exportFingerprint(source, ".ts").exports, exports, source);
  assert.deepEqual(exportFingerprint("export const View = (a) => <p>{a}</p>;", ".jsx").exports, ["fn:View:1"]);
});

test("P-5.2 a fingerprint is the hash of the exports, for JavaScript and TypeScript only", () => {
  const { supported, hash } = exportFingerprint("export const a = 1;", ".js");
  assert.equal(supported, true);
  assert.match(hash, /^[0-9a-f]{64}$/);
  for (const ext of [".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"]) assert.equal(exportFingerprint("export const a = 2;", ext).hash, hash, ext);
  for (const ext of [".py", ".go", ".php", ".rs", ".rb", ""]) assert.deepEqual(exportFingerprint("x = 1", ext), { supported: false, hash: null }, ext);
});

const BODY_ONLY = [
  ["export function f(a) { return a; }", "export function f(b) { return b + 1; }"],
  ["export const f = (a) => a;", "export const f = (a) => a + 1;"],
  ["export const f = function (a) { return a; };", "export const f = function (a) { return 2; };"],
  ["export default function (a) { return a; }", "export default function (a) { return 2; }"],
  ["const f = (a) => a; export default f;", "const f = (a) => a + 1; export default f;"],
];
const NEW_INTERFACE = [
  ["export const a = 1;", "export const a = 1; export const b = 1;"],
  ["export const a = 1; export const b = 1;", "export const a = 1;"],
  ["export const a = 1;", "export const b = 1;"],
  ["export const f = (a) => a;", "export const f = (a, b) => a;"],
  ["export const f = (a) => a;", "export class f {}"],
  ["export default function (a) {}", "export default function (a, b) {}"],
  ["export default function (a) {}", "export default class {}"],
  ["const a = 1;", "const a = 1; export default a;"],
  ["const f = (a) => a; export default f;", "const f = (a, b) => a; export default f;"],
];

test("P-5.2 interface_changed names the changed files with other exports, and none whose bodies alone changed", () => {
  const rows = [...BODY_ONLY, ...NEW_INTERFACE];
  const { dir } = newRepo(Object.fromEntries(rows.map(([before], index) => [`src/f${index}.js`, `${before}\n`])));
  rows.forEach(([, now], index) => write(path.join(dir, `src/f${index}.js`), `${now}\n`));
  write(path.join(dir, "src/no-script.py"), "x = 1\n");
  const expected = NEW_INTERFACE.map((_, index) => `src/f${BODY_ONLY.length + index}.js`).sort();
  assert.deepEqual(reachableTests({ repo: dir }).interface_changed, expected);
});

// ---- P-5.3: when every test has to run

const MANIFEST = /is a package manifest or a lockfile/;
const RUNNER = /configures a test runner/;
const HELPER = /is a shared test helper/;
const RUN_TIME = /loads files at run time/;
const WAS_RUN_TIME = /loaded files at run time before the change/;
const UNREAD = /is in a language whose imports are not read/;
const FALLBACKS = [
  ["package-lock.json", "{}", MANIFEST], ["package.json", "{}", MANIFEST], ["sub/go.mod", "module m\n", MANIFEST],
  ["node_modules/dep/index.js", "", /belongs to an installed package/],
  ["vitest.config.ts", "", RUNNER], ["vite.config.js", "", RUNNER], ["sub/jest.config.cjs", "", RUNNER], ["pytest.ini", "", RUNNER],
  ["tox.ini", "", RUNNER], ["tsconfig.json", "{}", RUNNER], ["tsconfig.build.json", "{}", RUNNER], ["phpunit.xml", "", RUNNER], ["phpunit.xml.dist", "", RUNNER],
  ["test/helpers/env.mjs", "", HELPER], ["cypress/support/commands.js", "", HELPER], ["py/conftest.py", "", HELPER], ["src/setupTests.ts", "", HELPER],
  ["src/literal.js", "await import('./cart.js');\n", RUN_TIME], ["src/computed.js", "await import(name);\n", RUN_TIME],
  ["src/template.js", "await import(`./cart.js`);\n", RUN_TIME], ["src/spread.js", "module.exports = { ...require(name) };\n", RUN_TIME], ["src/joined.js", "require('./cart' + ext);\n", RUN_TIME],
  ["src/escaped.js", 'import "./c\\x61rt.js";\n', RUN_TIME], ["src/computed.php", "<?php require $name;\n", RUN_TIME],
  ["src/one.py", "import_module(name)\n", RUN_TIME], ["src/two.py", "__import__(name)\n", RUN_TIME],
  ["src/made-static.js", "await import(name);\n", WAS_RUN_TIME, ""], ["src/deleted.js", "await import('./cart.js');\n", WAS_RUN_TIME, null],
  ["src/cart.rb", "", UNREAD], ["src/data.json", "{}", UNREAD], ["test/fixture.json", "{}", UNREAD], ["test/README.md", "", UNREAD], ["src/model.tla", "", UNREAD],
];
const BOUNDED = [
  ["src/static.js", 'import "./cart.js";\nconst cart = require("./cart.js");\n', []],
  ["docs/guide.md", "", []], ["docs/guide.mdx", "", []], ["docs/guide.rst", "", []], ["docs/guide.txt", "", []], ["docs/guide.adoc", "", []],
  ["spec/cart_spec.rb", "", ["spec/cart_spec.rb"]],
  ["checks/run.sh", "", ["checks/run.sh"]],
  ["src/inside.rs", "", ["src/inside.rs"]], ["src/rate.rs", "", ["src/inside.rs"]],
];
const NAMED_TESTS = [
  "named/ATest.php", "named/__tests__/a.js", "named/__tests__/b.mts", "named/__tests__/c.cjs", "named/__tests__/d.tsx", "named/__tests__/deep/total.js", "named/a.spec.ts", "named/a.test.mjs",
  "named/a_test.go", "named/a_test.py", "named/a_test.rs", "named/test_a.py", "named/tests/a.rs",
];
const RUST_TESTS = {
  "named/tests/deep/inside.rs": "#[test]\nfn holds() {}\n", "named/tests/deep/later.rs": "#[tokio::test]\nasync fn holds() {}\n",
  "src/inside.rs": "mod rate;\n#[cfg(test)]\nmod tests {\n  #[test]\n  fn holds() {}\n}\n",
};
const NO_TESTS = {
  ".claude/specs/test/trial.mjs": "", ".claude/specs/evidence/demo.test.mjs": "", "named/fixtures/sample.test.mjs": "", "named/__fixtures__/sample.test.mjs": "",
  "named/__tests__/__snapshots__/cart.test.js.snap": "", "named/__tests__/data.json": "{}", "named/test/TestCase.php": "", "named/test/fixture.mjs": "",
  "named/test/help.go": "", "named/tests/build.py": "", "named/tests/deep/mod.rs": "pub fn latest() {}\n", "node_modules/dep/tests/inside.rs": "#[test]\nfn holds() {}\n",
  "src/fixtures/inside.rs": "#[test]\nfn holds() {}\n", ".cache/inside.rs": "#[test]\nfn holds() {}\n",
  "named/vendor/dep/src/lib.rs": "#[test]\nfn holds() {}\n",
};
const TEST_GLOBS = ["checks/**"];
const mixed = newRepo({
  ...Object.fromEntries([...FALLBACKS, ...BOUNDED].map(([file, text]) => [file, text])),
  "src/cart.js": "", "test/cart.test.js": 'import "../src/cart.js";\n', "node_modules/dep/test/dep.test.js": "", "test/run.out": "",
  "checks/fixtures/price.json": "{}", "checks/price.mjs": "", ...Object.fromEntries(NAMED_TESTS.map((file) => [file, ""])), ...RUST_TESTS, ...NO_TESTS,
});
for (const [file, , , now] of FALLBACKS) {
  if (now === null) fs.rmSync(path.join(mixed.dir, file));
  else if (now !== undefined) write(path.join(mixed.dir, file), now);
}
const ALL_TESTS = ["checks/fixtures/price.json", "checks/price.mjs", "checks/run.sh", ...NAMED_TESTS, ...Object.keys(RUST_TESTS), "spec/cart_spec.rb", "test/cart.test.js"].sort();

for (const [file, , reason] of FALLBACKS) {
  test(`P-5.3 a change of ${file} runs every test`, () => {
    const found = reachableTests({ repo: mixed.dir, changedFiles: ["src/static.js", file], testGlobs: TEST_GLOBS });
    assert.equal(found.fallback_all, true);
    assert.match(found.fallback_reason, reason);
    assert.ok(found.fallback_reason.startsWith(`${file} `), found.fallback_reason);
    assert.deepEqual(found.tests, ALL_TESTS);
  });
}

test("P-5.3 a change of a file with static imports alone, a document or a test of its own does not", () => {
  for (const [file, , tests] of BOUNDED) {
    const { fallback_all, fallback_reason, tests: found } = reachableTests({ repo: mixed.dir, changedFiles: [file], testGlobs: TEST_GLOBS });
    assert.deepEqual({ fallback_all, fallback_reason, found }, { fallback_all: false, fallback_reason: null, found: tests }, file);
  }
  const ran = runCli("--repo", mixed.dir, "--changed", "package.json", "--test-paths", JSON.stringify(TEST_GLOBS));
  assert.deepEqual(ran.stdout.trim().split("\n"), ALL_TESTS);
  assert.match(ran.stderr, /^every test: package\.json /);
  const dynamic = buildImportGraph(mixed.dir).dynamic_files;
  assert.deepEqual(dynamic, FALLBACKS.filter(([, , reason]) => reason === RUN_TIME).map(([file]) => file).sort());
});

// ---- P-5.4: forward closures, and the obligations they invalidate

const CLOSURES = [
  { entry: "whole.js", files: ["cart.js", "helper.js", "whole.js"], reason: null },
  { entry: "spread.cjs", files: ["helper.js", "spread.cjs"], reason: null },
  { entry: "lazy.js", files: ["helper.js", "lazy.js"], reason: null },
  { entry: "cycle.js", files: ["cycle.js", "other.js"], reason: null },
  { entry: "computed.js", files: ["cart.js", "computed.js", "helper.js"], reason: /^computed\.js loads a file whose name is computed$/ },
  { entry: "missing.js", files: ["missing.js"], reason: /^missing\.js imports \.\/gone\.js, which is no file of the repository$/ },
  { entry: "link.js", files: ["link.js"], reason: /^link\.js imports gone\.js, which is no file of the repository$/ },
  { entry: "alias.js", files: ["alias.js"], reason: /^alias\.js imports #cart,/ },
  { entry: "rooted.js", files: ["rooted.js"], reason: /^rooted\.js imports \/cart\.js,/ },
  { entry: "data.js", files: ["data.js", "data.json"], reason: /^data\.json is in a language whose imports are not read$/ },
  { entry: "missing.py", files: ["missing.py", "pkg/__init__.py"], reason: /^missing\.py imports pkg\.gone,/ },
  { entry: "relative.py", files: ["relative.py"], reason: /^relative\.py imports \.gone,/ },
  { entry: "external.py", files: ["external.py"], reason: null },
  { entry: "missing.go", files: ["missing.go"], reason: /^missing\.go imports ex\.com\/m\/gone,/ },
  { entry: "missing.php", files: ["missing.php"], reason: /^missing\.php imports App\\Gone,/ },
  { entry: "unloaded.php", files: ["unloaded.php"], reason: /^unloaded\.php imports gone\.php,/ },
  { entry: "missing.rs", files: ["missing.rs"], reason: /^missing\.rs imports mod gone,/ },
  { entry: "loose.rs", files: ["loose.rs"], reason: /^loose\.rs imports crate::gone,/ },
  { entry: "no-such-file.js", files: [], reason: /^no-such-file\.js is no file of the repository$/ },
];
const closing = newRepo({
  "whole.js": 'import "node:fs";\nimport "acorn";\nimport "./cart.js";\n', "cart.js": 'require("./helper.js");\n', "helper.js": "",
  "spread.cjs": 'module.exports = { ...require("./helper.js") };\n', "lazy.js": 'await import("./helper.js");\n', "cycle.js": 'import "./other.js";\n', "other.js": 'import "./cycle.js";\n',
  "computed.js": 'import "./cart.js";\nawait import(name);\n', "missing.js": 'import "./gone.js";\n', "alias.js": 'import "#cart";\n', "rooted.js": 'import "/cart.js";\n',
  "data.js": 'import "./data.json";\n', "data.json": "{}", "pkg/__init__.py": "", "missing.py": "import pkg.gone\n", "relative.py": "from .gone import x\n", "external.py": "import os.path\n",
  "go.mod": "module ex.com/m\n", "missing.go": 'package m\nimport "ex.com/m/gone"\n', ...COMPOSER, "missing.php": "<?php\nuse App\\Gone;\n", "unloaded.php": "<?php\nrequire 'gone.php';\n",
  "missing.rs": "mod gone;\n", "loose.rs": "use crate::gone;\n",
});
fs.symlinkSync("gone.js", path.join(closing.dir, "link.js"));
closing.git("add", "link.js");
closing.git("commit", "-qm", "link");

test("P-5.4 a closure holds every file found, and says why it may not be complete", () => {
  for (const ref of [null, "HEAD"]) {
    for (const { entry, files, reason } of CLOSURES) {
      const found = transitiveClosure({ repo: closing.dir, entryFiles: [entry], ref });
      assert.deepEqual(found.files, files, entry);
      assert.equal(found.complete, reason === null, entry);
      if (reason) assert.match(found.reason, reason);
      else assert.equal(found.reason, null, entry);
    }
  }
  const both = transitiveClosure({ repo: closing.dir, entryFiles: ["missing.js", "lazy.js"], ref: "HEAD" });
  assert.deepEqual(both.files, ["helper.js", "lazy.js", "missing.js"]);
  assert.equal(both.complete, false);
});

test("P-5.4 a closure starts from the files of a commit and the readable files of its folders, and from no other form of a path", () => {
  const filesOf = sourceFilesAt(mixed.dir, mixed.head());
  assert.deepEqual(filesOf(["test/", "sub", "docs/guide.md", "src/cart.js/", "src/cart", "none"]), ["docs/guide.md", "sub/jest.config.cjs", "test/cart.test.js", "test/helpers/env.mjs"]);
});

test("P-5.4 the closures of the last 4,096 entries at a commit are kept, by repository, commit and entry", () => {
  const entries = Array.from({ length: 4097 }, (_, index) => `f${index}.js`);
  const { dir, git, head } = newRepo(Object.fromEntries(entries.map((file) => [file, ""])));
  const first = head();
  write(path.join(dir, "f0.js"), 'import "./f1.js";\n');
  git("commit", "-qam", "second");
  const second = head();
  const closure = (entry, ref) => transitiveClosure({ repo: dir, entryFiles: [entry], ref }).files;
  assert.deepEqual(closure("f0.js", first), ["f0.js"]);
  assert.deepEqual(closure("f0.js", second), ["f0.js", "f1.js"]);
  write(path.join(dir, "f0.js"), 'import "./f2.js";\n');
  assert.deepEqual(closure("f0.js", null), ["f0.js", "f2.js"]);
  write(path.join(dir, "f0.js"), "");
  assert.deepEqual(closure("f0.js", null), ["f0.js"], "the working tree is read each time");

  const kept = entries.slice(1);
  assert.equal(transitiveClosure({ repo: dir, entryFiles: kept, ref: first }).files.length, kept.length);
  fs.renameSync(path.join(dir, ".git"), path.join(dir, "git-away"));
  assert.deepEqual(transitiveClosure({ repo: dir, entryFiles: kept, ref: first }).files.length, kept.length);
  assert.throws(() => closure("f0.js", first), /git rev-parse failed/, "4,096 entries came after it");
});

const MAX_STEPS = 7;
installFakeDocker(T.root, {
  model: { services: Object.fromEntries(["web", "web-api", "web-web"].map((name) => [name, { build: { context: "." } }])) },
  exec: execRules(Array.from({ length: MAX_STEPS }, (_, index) => [`AC-${index + 1}`, `P-${index + 1}.1`]).flat()),
});

const HELPER_FILE = "src/helper.mjs";
const CHECKED = {
  [HELPER_FILE]: "export const rate = 1;\n",
  "src/cart.mjs": 'import { rate } from "./helper.mjs";\nexport const cart = rate;\n',
  "src/lazy.mjs": 'export const { rate } = await import("./helper.mjs");\n',
  "src/other.mjs": "export const other = 1;\n",
  "test/cart.test.mjs": 'import test from "node:test";\nimport "../src/cart.mjs";\ntest("holds", () => {});\n',
  "test/lazy.test.mjs": 'import test from "node:test";\nimport "../src/lazy.mjs";\ntest("holds", () => {});\n',
  "test/computed.test.mjs": 'import test from "node:test";\nimport "../src/cart.mjs";\nconst name = "node:fs";\nawait import(name);\ntest("holds", () => {});\n',
  "test/other.test.mjs": 'import test from "node:test";\nimport "../src/other.mjs";\ntest("holds", () => {});\n',
  "checks/package.json": '{"main":"./run.mjs"}\n',
  "checks/run.mjs": 'import "../src/cart.mjs";\n',
};
const ownFile = (step) => `src/f${step}.mjs`;
const tick = (text) => `\`${text}\``;

/** Step i + 1 delivers AC-(i + 1), which a reviewer judges; its check is `cmd`, and it edits `edits` beside a file of its own. */
function planText(steps, aliases) {
  const section = (title, lines) => [`## ${title}`, "", ...lines, ""];
  return [
    "# fixture plan", "> Status: APPROVED by user on 2026-12-24", "",
    ...(aliases ? section("Repos", aliases.map((alias) => `- ${tick(alias)} the ${alias} repo`)) : []),
    ...section("Steps", steps.flatMap(({ repo, edits }, index) => [
      `### Step ${index + 1}. Step ${index + 1}`, "Depends on: none", ...(repo ? [`Repo: ${repo}`] : []),
      `Files: ${[ownFile(index + 1), ...(edits ? [edits] : [])].map(tick).join(", ")}`, "",
    ])),
    ...(aliases ? section("Test paths", [`- ${tick(`${aliases[0]}:probes/**`)}`]) : []),
    ...section("AC trace table", [
      "| AC | Delivering step | Verified by |", "|---|---|---|",
      ...steps.map(({ cmd, kind = "behavioral_test" }, index) => `| AC-${index + 1} | ${index + 1} | ${cmd ? `[${kind}] [existing] ${tick(cmd)}` : `[static_assertion] [new] ${tick(`test -f ${ownFile(index + 1)}`)}`} |`),
    ]),
    ...section("Pins", steps.map((_, index) => `- P-${index + 1}.1 [AC-${index + 1}.E1] step ${index + 1} holds`)),
  ].join("\n");
}

const specText = (steps) => ["# fixture spec", "", "## Acceptance criteria", "", ...steps.flatMap((_, index) => [
  `- AC-${index + 1} step ${index + 1} holds.`, "", "```contract", `ac: AC-${index + 1}`, "ensures:", `  E1: "step ${index + 1} holds"`, "verify:", "  E1: review", "```", "",
])].join("\n");

async function startBuild(name, steps, aliases) {
  const dir = path.join(T.root, name);
  const place = aliases
    ? { workspace: makeWorkspace(dir, "ws", aliases, { stateDir: T.stateDir, files: CHECKED }).ws }
    : { repo: makeRepo(dir, "repo", { stateDir: T.stateDir, files: CHECKED }) };
  const runtime = runtimeFor(steps.flatMap((_, index) => [`AC-${index + 1}`, `P-${index + 1}.1`]));
  if (aliases) for (const check of Object.values(runtime.checks)) check.service = `web-${aliases[0]}`;
  const plan = path.join(dir, "build.plan.md");
  write(plan, planText(steps, aliases));
  write(path.join(dir, "build.md"), specText(steps));
  return createNewRulesBuild(tools, dir, { ...place, plan, runtime, params: { lane_iter_cap: 1, max_lanes: 5 } });
}

/** Lands these steps in one wave and gives the checks that its merge ran and the prompts of its lanes. */
async function landWave(run, steps, numbers) {
  await D.call("route_wave", { run_id: run.run_id, candidates: numbers.map((step) => `T-${step}`) });
  const lanes = [];
  for (const step of numbers) lanes.push(await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: `T-${step}` }));
  const ended = await Promise.allSettled(lanes.map(({ command }, index) => {
    const { edits } = steps[numbers[index] - 1];
    const executor = `echo '// own' > ${ownFile(numbers[index])}${edits ? `; echo '// edited' >> ${edits}` : ""}`;
    return D.runShellAsync(command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  }));
  assert.deepEqual(ended.map(({ reason }) => reason), lanes.map(() => undefined));
  for (const { lane_id, task_id } of lanes) {
    const { lane_status, ...rest } = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id });
    assert.equal(lane_status, "attesting", JSON.stringify(rest));
    await D.attest(run, lane_id, task_id);
  }
  await D.merge(run);
  D.gateOpen(run);
  const { merge } = read(run.state_file).waves.at(-1);
  return { prompts: lanes.map(({ prompt_file }) => fs.readFileSync(prompt_file, "utf8")), ran: merge.local_checks.map(({ ac, exit }) => [ac, exit]) };
}

async function standing(run) {
  const { contract_obligations: obligations } = await D.call("impl_status", { run_id: run.run_id });
  return Object.fromEntries(obligations.map(({ id, status, carried, invalidated_by }) => [id.split(".")[0], carried ? "carried" : invalidated_by ?? status]));
}

const passed = (count) => Array.from({ length: count }, (_, index) => [`AC-${index + 1}`, 0]);

test("P-5.4 a later edit of an indirectly imported helper invalidates what a check showed, an unrelated edit does not, and each merge runs every check", async () => {
  const steps = [
    { cmd: "node --test test/cart.test.mjs" }, { cmd: "node --test test/lazy.test.mjs" }, { cmd: "node --test test/computed.test.mjs" },
    { cmd: "node checks/", kind: "static_assertion" }, { cmd: "node --test test/other.test.mjs" }, {}, { edits: HELPER_FILE },
  ];
  const run = await startBuild("single", steps);
  const { prompts, ran } = await landWave(run, steps, [1, 2, 3, 4, 5]);
  assert.deepEqual(ran, passed(5));
  const startedFrom = read(run.state_file).lanes[0].start_from;
  const innerLoop = prompts[0].split("\n").find((line) => line.includes("bin/reachable-tests.mjs") && line.includes(`--repo . --base '${startedFrom}'`));
  assert.match(innerLoop ?? "no line with the command", /--base '\w+'` prints.*`every test:`, do not run them all: run the checks of this step and the test files you touched\b/);

  assert.deepEqual((await landWave(run, steps, [6])).ran, passed(6));
  const unrelated = await standing(run);
  for (const ac of ["AC-1", "AC-2", "AC-3", "AC-4", "AC-5"]) assert.equal(unrelated[ac], "carried", ac);

  assert.deepEqual((await landWave(run, steps, [7])).ran, passed(7));
  const edited = await standing(run);
  for (const ac of ["AC-1", "AC-2", "AC-3", "AC-4"]) assert.deepEqual(edited[ac], [{ wave: 3, paths: [HELPER_FILE] }], ac);
  assert.equal(edited["AC-5"], "carried");
});

test("P-5.4 in a workspace the helper of one repository invalidates that repository's check alone", async () => {
  const cmd = "node --test test/cart.test.mjs";
  const steps = [{ repo: "api", cmd }, { repo: "web", cmd }, { repo: "api" }, { repo: "web", edits: HELPER_FILE }];
  const run = await startBuild("several", steps, ["api", "web"]);
  const { prompts: [api, web], ran } = await landWave(run, steps, [1, 2]);
  assert.deepEqual(ran, passed(2));
  assert.match(api, /bin\/reachable-tests\.mjs' --repo \. --base '\w+' --test-paths '\["probes\/\*\*"\]'` prints/);
  assert.match(web, /bin\/reachable-tests\.mjs' --repo \. --base '\w+'` prints/);
  assert.deepEqual((await landWave(run, steps, [3])).ran, passed(3));
  const unrelated = await standing(run);
  assert.deepEqual([unrelated["AC-1"], unrelated["AC-2"]], ["carried", "carried"]);

  assert.deepEqual((await landWave(run, steps, [4])).ran, passed(4));
  const edited = await standing(run);
  assert.equal(edited["AC-1"], "carried");
  assert.deepEqual(edited["AC-2"], [{ wave: 3, paths: [`web:${HELPER_FILE}`] }]);
});
