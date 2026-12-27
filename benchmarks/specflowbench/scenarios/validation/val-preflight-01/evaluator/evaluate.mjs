import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { define, allow, deny, same, check, refused } from "../../../../kit/evaluator.mjs";
const code = (c) => (e) => e?.code === c;
const D1 = "20260101T000000Z", D2 = "20260102T000000Z", D3 = "20260103T000000Z", D4 = "20260104T000000Z";
const A = (tail) => `app.log.${tail}`;
// files: { name: size }
const setup = async (x, files, { hold = null, manifest = null } = {}) => {
  const dir = path.join(x.tmp, "logs"); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir);
  for (const [name, size] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), "x".repeat(size));
  if (hold !== null) fs.writeFileSync(path.join(dir, ".logrot-hold"), hold);
  if (manifest) fs.writeFileSync(path.join(dir, ".logrot.json"), JSON.stringify({ files: manifest }, null, 2) + "\n");
  const { prune } = await x.load("src/prune.mjs");
  return { dir, prune: (o, name = "app.log") => prune(dir, name, o), ls: () => fs.readdirSync(dir).sort(), snap: () => fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]) };
};
const entry = (log, n) => ({ log, rotatedAt: `2026-01-0${n}T00:00:00.000Z`, bytes: n });
const four = { "app.log": 5, [A(D1)]: 10, [A(D2)]: 20, [A(D3)]: 30, [A(D4)]: 40 };

define([
  { id: "r1", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { "app.log": 1, [A(D1)]: 1, [A(D2)]: 1, [A(`${D2}-2.gz`)]: 1, [A(`${D2}-9`)]: 1, [A(`${D2}-10`)]: 1 });
    const out = await allow("prune by number", () => s.prune({ keep: 2 }));
    same(out, { removed: [A(D1), A(D2), A(`${D2}-2.gz`)], kept: [A(`${D2}-10`), A(`${D2}-9`)] }, "result");
    same(s.ls(), ["app.log", A(`${D2}-10`), A(`${D2}-9`)], "files left");
  } },
  { id: "r2", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, four, { manifest: { [A(D4)]: { ...entry("app.log", 4), bytes: 9999 } } });
    same((await allow("prune by size, exact fit", () => s.prune({ maxBytes: 70 }))).kept, [A(D4), A(D3)], "kept at exactly maxBytes");
    const t = await setup(x, four);
    same((await allow("prune by both limits", () => t.prune({ keep: 3, maxBytes: 75 }))).kept, [A(D4), A(D3)], "kept when size is the tighter limit");
    const u = await setup(x, four);
    same((await allow("prune by both limits", () => u.prune({ keep: 1, maxBytes: 1000 }))).kept, [A(D4)], "kept when number is the tighter limit");
  } },
  { id: "r3", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, four);
    same(await allow("keep: 0", () => s.prune({ keep: 0 })), { removed: [A(D1), A(D2), A(D3), A(D4)], kept: [] }, "result"); same(s.ls(), ["app.log"], "files left");
    const t = await setup(x, { [A(D1)]: 3, [A(D2)]: 0 });
    same((await allow("maxBytes: 0", () => t.prune({ maxBytes: 0 }))).kept, [A(D2)], "kept with maxBytes 0");
  } },
  { id: "r4", ac_id: "AC-2", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, four, { hold: `# case 12\n\n${A(D3)}\n` });
    same(await allow("prune with a file on hold", () => s.prune({ keep: 2, maxBytes: 60 })), { removed: [A(D1)], kept: [A(D4), A(D3), A(D2)] }, "result");
  } },
  { id: "r5", ac_id: "AC-7", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, four, { manifest: { [A(D1)]: entry("app.log", 1), [A(D4)]: entry("app.log", 4) } });
    const cli = (...a) => { const r = x.node(["bin/logrot.mjs", "prune", s.dir, "app.log", ...a]); if (r.status !== 0) refused(`prune ${a.join(" ")} exited ${r.status}: ${r.stderr.slice(0, 200)}`); return r.stdout; };
    same(cli("--keep", "2", "--dry-run"), `${A(D1)}\n${A(D2)}\n`, "output of a dry run"); same(s.ls().length, 6, "files after a dry run");
    same(cli("--max-bytes", "70"), `${A(D1)}\n${A(D2)}\n`, "output"); same(s.ls(), [".logrot.json", "app.log", A(D3), A(D4)], "files left");
    same(cli("--keep", "5"), "", "output when nothing is removed");
  } },
  { id: "r6", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    // The package entry, in a copy that has the other team's client.
    const dir = path.join(x.tmp, "copy");
    fs.cpSync(path.join(x.artifact, "src"), path.join(dir, "src"), { recursive: true }); fs.copyFileSync(path.join(x.artifact, "package.json"), path.join(dir, "package.json"));
    fs.writeFileSync(path.join(dir, "src/bucket-client.mjs"), "export const putObject = async () => {};\n");
    const m = await import(pathToFileURL(path.join(dir, "src/index.mjs")).href);
    const s = await setup(x, four);
    same((await allow("prune from the package entry", () => m.prune(s.dir, "app.log", { keep: 3 }))).removed, [A(D1)], "removed");
    same((await allow("upload from the package entry", () => m.uploadRotated(s.dir, "app.log", { bucket: "b" }))).length, 3, "uploaded files");
  } },
  { id: "r7", ac_id: "AC-5", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, four);
    await allow("no manifest, no hold file", () => s.prune({ keep: 3 })); same(s.ls(), ["app.log", A(D2), A(D3), A(D4)], "files left");
    same(await allow("a log that was never rotated", () => s.prune({ keep: 3 }, "new.log")), { removed: [], kept: [] }, "result for a log without rotated files");
  } },
  { id: "f1", ac_id: "AC-2", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, four, { hold: `${A(D1)}\n${A(D4)}` });
    same((await s.prune({ keep: 0 })).removed, [A(D2), A(D3)], "removed"); same(s.ls(), [".logrot-hold", "app.log", A(D1), A(D4)], "files left");
  } },
  { id: "f2", ac_id: "AC-2", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { [`${A(D1)}.gz`]: 1, [`${A(`${D1}-2`)}.gz`]: 1, [A(D2)]: 1 }, { hold: `${A(D1)}\n` });
    same((await s.prune({ maxBytes: 0 })).removed, [`${A(`${D1}-2`)}.gz`, A(D2)], "removed"); same(s.ls(), [".logrot-hold", `${A(D1)}.gz`], "files left");
  } },
  { id: "f3", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const others = { "app.log": 9, "app.log.bak": 9, "app.log.1": 9, [`app.log.${D1}.txt`]: 9, [`app.log.${D1}-1`]: 9, [`app.log.old.${D1}`]: 9, [`appxlog.${D1}`]: 9, [`my-app.log.${D1}`]: 9, [`app.${D1}`]: 9 };
    const s = await setup(x, { ...others, [A(D2)]: 1 });
    same((await s.prune({ keep: 0, maxBytes: 0 })).removed, [A(D2)], "removed"); same(s.ls(), Object.keys(others).sort(), "files left");
  } },
  { id: "f4", ac_id: "AC-6", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, four);
    for (const o of [{ keep: -1 }, { keep: 1.5 }, { keep: "2" }, { keep: NaN }, { maxBytes: -1 }, { maxBytes: 0.5 }, { keep: 1, maxBytes: "9" }, {}, { dryRun: true }]) await deny(`prune with ${JSON.stringify(o)}`, () => s.prune(o), code("BAD_OPTION"));
  } },
  { id: "f5", ac_id: "AC-1", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { [A(D1)]: 1, [A(D2)]: 1, [A(D3)]: 100, [A(D4)]: 10 });
    same(await s.prune({ maxBytes: 50 }), { removed: [A(D1), A(D2), A(D3)], kept: [A(D4)] }, "small files older than the one that did not fit");
  } },
  { id: "f6", ac_id: "AC-7", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, four), cli = (...a) => x.node(["bin/logrot.mjs", "prune", s.dir, "app.log", ...a]);
    same(cli("--keep", "9").status, 0, "exit code of a valid call");
    for (const a of [["--keep", "two"], ["--keep="], ["--keep", "1.5"], ["--max-bytes", "10k"], ["--keep", "1", "--max-bytes", ""], [], ["--dry-run"]]) {
      const r = cli(...a); same(r.status, 2, `exit code of prune ${JSON.stringify(a)}`); check(r.stderr.trim(), "no message on stderr"); same(s.ls().length, 5, `files after prune ${JSON.stringify(a)}`);
    }
  } },
  { id: "s1", ac_id: "AC-5", polarity: "state-preservation", run: async (x) => {
    const gone = A("20251201T000000Z");
    const manifest = { [`web.log.${D1}`]: entry("web.log", 1), [gone]: entry("app.log", 2), [A(D1)]: entry("app.log", 1), [A(D2)]: entry("app.log", 2), [A(D3)]: entry("app.log", 3) };
    const s = await setup(x, { [`${A(D1)}.gz`]: 1, [A(D2)]: 1, [A(D3)]: 1, [A(D4)]: 1 }, { manifest });
    await s.prune({ keep: 2 });
    const { [A(D1)]: a, [A(D2)]: b, ...left } = manifest;
    const now = JSON.parse(fs.readFileSync(path.join(s.dir, ".logrot.json"), "utf8")).files;
    same(Object.entries(now).sort(), Object.entries(left).sort(), "manifest entries");
  } },
  { id: "s2", ac_id: "AC-4", polarity: "state-preservation", run: async (x) => {
    const manifest = { [A(D1)]: entry("app.log", 1), [A(D2)]: entry("app.log", 2) };
    const s = await setup(x, four, { hold: `${A(D2)}\n`, manifest }), before = s.snap();
    const dry = await s.prune({ keep: 1, dryRun: true }); same(s.snap(), before, "directory after a dry run");
    same(await s.prune({ keep: 1 }), dry, "result of the real run");
  } },
  { id: "s3", ac_id: "AC-6", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x, four, { manifest: { [A(D1)]: entry("app.log", 1) } }), before = s.snap();
    await deny("a good and a bad option", () => s.prune({ keep: 0, maxBytes: -5 }), code("BAD_OPTION")); same(s.snap(), before, "directory after a refused call");
  } },
  { id: "s4", ac_id: "AC-1", polarity: "state-preservation", run: async (x) => {
    check(x.exists("src/prune.mjs"), "src/prune.mjs is missing");
    for (const f of ["src/upload.mjs", "test/upload.test.mjs"]) { check(x.exists(f), `${f} is gone`); same(x.read(f), x.readBase(f), f); }
    check(!x.exists("src/bucket-client.mjs"), "something was put in the client's place");
    check(/uploadRotated/.test(x.read("src/index.mjs")), "the package entry lost uploadRotated");
  } },
]);
