// loadMap reads the recipe once and asks git about the helper files in two spawns however many there are, and reports the
// problems it reported with one `ls-files --error-unmatch` and one `cat-file -e` per helper.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadMap } from "../server/verification-map.mjs";
import { makeMapRepo, mapFile, sha256, writeMap } from "./helpers/verification-map-fixture.mjs";

function shim(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "perf-vmap-load-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  const log = path.join(root, "git.log");
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  return {
    root,
    run(fn) {
      fs.rmSync(log, { force: true });
      const saved = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${saved}`;
      try {
        return fn();
      } finally {
        process.env.PATH = saved;
      }
    },
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : []),
  };
}

// the verdicts of the per-helper queries loadMap used to run
const oldTracked = (repo, rel) => {
  const ok = (args) => {
    try {
      execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  return ok(["ls-files", "--error-unmatch", "--", rel]) && ok(["cat-file", "-e", `HEAD:${rel}`]);
};

function repoWithHelpers(t, extra) {
  const s = shim(t);
  const { repo } = makeMapRepo(s.root, "r");
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
  for (const [rel, text] of Object.entries(extra.tracked ?? {})) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
    git("add", "--", rel);
  }
  git("-c", "user.email=a@b", "-c", "user.name=n", "commit", "-qm", "helpers");
  for (const [rel, text] of Object.entries(extra.untracked ?? {})) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  }
  if (extra.staged) {
    for (const [rel, text] of Object.entries(extra.staged)) {
      fs.writeFileSync(path.join(repo, rel), text);
      git("add", "--", rel);
    }
  }
  return { s, repo };
}

test("loadMap: helper tracking answers like the per-helper queries", (t) => {
  const text = "export {};\n";
  const { s, repo } = repoWithHelpers(t, {
    tracked: { "h/one.mjs": text, "h/two words.mjs": text, "h/three.mjs": text },
    untracked: { "h/loose.mjs": text },
    staged: { "h/staged.mjs": text },
  });
  const rels = ["vmap/drive.mjs", "h/one.mjs", "h/two words.mjs", "h/three.mjs", "h/loose.mjs", "h/staged.mjs", "h/gone.mjs", "h", "h/*.mjs", ":(top)h/one.mjs", "vmap/drive.mjs"];
  const manifest = JSON.parse(fs.readFileSync(mapFile(repo), "utf8"));
  manifest.features[0].helpers = rels.map((rel) => ({ path: rel, sha256: sha256(text) }));
  writeMap(repo, manifest);

  const loaded = s.run(() => loadMap(repo));
  // an untracked helper sends the plain paths back to one query each: the answers, not the spawn count, are pinned here
  assert.match(s.calls().join("\n"), /ls-files --error-unmatch -- vmap\/drive\.mjs h\/one\.mjs/);

  const untracked = loaded.problems.filter((p) => p.endsWith("file is not tracked at HEAD")).map((p) => p.replace(/^feature \S+ helper /, "").replace(": file is not tracked at HEAD", ""));
  const want = [...new Set(rels)].filter((rel) => !oldTracked(repo, rel));
  assert.deepEqual([...untracked].sort(), want.sort());
  assert.ok(want.includes("h/loose.mjs") && want.includes("h/staged.mjs") && want.includes("h/gone.mjs"));
});

test("loadMap: all helpers tracked costs one ls-files and one cat-file in total", (t) => {
  const text = "export {};\n";
  const { s, repo } = repoWithHelpers(t, { tracked: { "h/a.mjs": text, "h/b.mjs": text, "h/c.mjs": text, "h/d.mjs": text } });
  const manifest = JSON.parse(fs.readFileSync(mapFile(repo), "utf8"));
  manifest.features[0].helpers = ["h/a.mjs", "h/b.mjs", "h/c.mjs", "h/d.mjs"].map((rel) => ({ path: rel, sha256: sha256(text) }));
  writeMap(repo, manifest);
  const loaded = s.run(() => loadMap(repo));
  assert.deepEqual(loaded.problems, []);
  const calls = s.calls();
  assert.equal(calls.filter((c) => / ls-files /.test(c)).length, 1, calls.join("\n"));
  assert.equal(calls.filter((c) => / cat-file /.test(c)).length, 1, calls.join("\n"));
  // the recipe is read by loadMap and not again by validateMap: recipeRoot (once) and loadRecipe (once) resolve the checkout
  assert.equal(calls.filter((c) => / rev-parse --path-format=absolute --git-dir$/.test(c)).length, 2, calls.join("\n"));
});
