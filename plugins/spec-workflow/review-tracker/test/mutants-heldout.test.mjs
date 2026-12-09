import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const jsonFiles = (dir) => fs.readdirSync(dir).filter((name) => name.endsWith(".json")).sort().map((name) => read(path.join(dir, name)));

test("P-6.1 the six held-out defects are distinct and separate from tuning mutations", () => {
  const heldout = jsonFiles(path.join(here, "mutants-heldout"));
  const tuning = jsonFiles(path.join(here, "mutants"));
  assert.deepEqual(heldout.map((m) => m.id), ["h01", "h02", "h03", "h04", "h05", "h06"]);
  const key = ({ file, find, replace }) => JSON.stringify([file, find, replace]);
  assert.equal(new Set(heldout.map(key)).size, heldout.length);
  for (const mutant of heldout) {
    assert.equal(mutant.set, "heldout");
    assert.equal(Object.hasOwn(mutant, "expect"), false);
    assert.match(mutant.file, /^server\/[\w-]+\.mjs$/);
    assert.ok(mutant.note.length > 10);
    assert.ok(!tuning.some((other) => key(other) === key(mutant)));
  }
});

test("P-6.2 each held-out mutation applies exactly once and leaves an importable module", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-heldout-shape-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(here, "../server");
  const copy = path.join(root, "server");
  fs.cpSync(source, copy, { recursive: true, filter: (file) => path.basename(file) !== "node_modules" });
  fs.symlinkSync(path.join(source, "node_modules"), path.join(copy, "node_modules"));
  fs.symlinkSync(path.join(here, "../bin"), path.join(root, "bin"));
  for (const mutant of jsonFiles(path.join(here, "mutants-heldout"))) {
    const original = fs.readFileSync(path.join(here, "..", mutant.file), "utf8");
    assert.equal(original.split(mutant.find).length, 2, mutant.id);
    const target = path.join(root, mutant.file);
    fs.writeFileSync(target, original.replace(mutant.find, () => mutant.replace));
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(target).href)})`], { env, encoding: "utf8", timeout: 10000 });
    assert.equal(result.status, 0, `${mutant.id}: ${result.stderr}`);
    fs.writeFileSync(target, original);
  }
});
