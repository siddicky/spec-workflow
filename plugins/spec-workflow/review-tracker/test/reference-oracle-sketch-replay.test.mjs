import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { harnessFacts } from "../server/reference-oracle.mjs";

const doc = readFileSync(new URL("../../skills/spec-ralplan/SKILL.md", import.meta.url), "utf8");
const section = doc.split("### Reference oracles\n")[1].split("\n### ")[0];
const fence = "`".repeat(3);
const sketch = (language) => section.split(`${fence}${language}\n`)[1].split(`\n${fence}`)[0];

const javascript = `
import { SourceTextModule, SyntheticModule } from "node:vm";
import { isDeepStrictEqual } from "node:util";
const [kind, source] = process.argv.slice(1);
const modules = {
  "node:fs": { default: {
    existsSync: () => true,
    readdirSync: () => ["saved.json"],
    readFileSync: () => '{"items":[],"coupon":null}',
  } },
  "node:util": { isDeepStrictEqual },
  "fast-check": { default: new Proxy({}, { get: () => () => ({}) }) },
  "../../src/ref/price.mjs": { price: () => 10 },
  "../../src/price.mjs": { price: () => {
    if (kind === "throws") throw new Error("production price failed");
    return 11;
  } },
};
const module = new SourceTextModule(source);
await module.link((name) => {
  const bindings = modules[name];
  return new SyntheticModule(Object.keys(bindings), function () {
    for (const [key, value] of Object.entries(bindings)) this.setExport(key, value);
  });
});
await module.evaluate();
`;

const python = `
import builtins, io, os, sys, types
kind, source = sys.argv[1:]
def module(name, **attrs):
    sys.modules[name] = types.ModuleType(name)
    vars(sys.modules[name]).update(attrs)
class Strategy:
    def __or__(self, other): return self
strategies = types.SimpleNamespace(**dict.fromkeys(
    ["fixed_dictionaries", "integers", "lists", "none", "sampled_from"],
    lambda *args, **kwargs: Strategy()))
identity = lambda *args, **kwargs: lambda fn: fn
module("hypothesis", given=identity, seed=identity, settings=identity, strategies=strategies)
def price(_):
    if kind == "throws": raise ValueError("production price failed")
    return 11
module("src")
module("src.ref")
module("src.ref.price", price=lambda _: 10)
module("src.price", price=price)
os.path.isdir = lambda _: True
os.listdir = lambda _: ["saved.json"]
builtins.open = lambda *args, **kwargs: io.StringIO('{"items":[],"coupon":null}')
exec(compile(source, "<documented harness>", "exec"))
`;

for (const [language, program, args] of [
  ["js", process.execPath, ["--experimental-vm-modules", "--input-type=module", "-e", javascript]],
  ["python", "python3", ["-B", "-c", python]],
]) {
  for (const kind of ["mismatch", "throws"]) {
    test(`${language} identifies the saved case and seed on replay failure (${kind})`, () => {
      const run = spawnSync(program, [...args, kind, sketch(language)], { encoding: "utf8" });
      assert.ifError(run.error);
      assert.equal(run.status, 1, run.stderr);
      const facts = harnessFacts(run.stdout, "AC-4");
      assert.deepEqual({ holds: facts.holds, seed: facts.seed, paths: facts.counterexamples }, {
        holds: false, seed: "42", paths: ["test/oracle/corpus/price/saved.json"],
      });
    });
  }
}
