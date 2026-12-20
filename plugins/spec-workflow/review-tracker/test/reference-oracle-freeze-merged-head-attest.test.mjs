import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const waveMerge = fileURLToPath(new URL("../bin/wave-merge.mjs", import.meta.url));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("the merge freezes files from the merged head after fixture refreshes", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-merged-head-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const worktree = path.join(root, "worktree");
  const out = path.join(root, "out");
  fs.mkdirSync(repo);

  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.test",
    "-c", "commit.gpgsign=false", ...args,
  ], { cwd: repo });
  const write = (file, text) => fs.writeFileSync(path.join(repo, file), text);

  git("init", "-q", "-b", "main");
  write(".gitattributes", "*.txt text eol=lf\n");
  write("ref.txt", "base reference\n");
  write("removed.txt", "committed reference\n");
  write("setup.mjs", 'import fs from "node:fs";\nfs.unlinkSync("removed.txt");\n');
  write("verify.mjs", [
    'import fs from "node:fs";',
    'fs.writeFileSync("ref.txt", "temporary reference\\n");',
    'fs.writeFileSync("generated.txt", "generated reference\\n");',
    "",
  ].join("\n"));
  git("add", ".");
  git("commit", "-qm", "base");
  git("branch", "integ");
  git("checkout", "-qb", "lane1");
  write("ref.txt", "landed reference\n");
  git("commit", "-qam", "land reference");

  const manifest = path.join(root, "manifest.json");
  fs.writeFileSync(manifest, JSON.stringify({
    wave: 1,
    lanes: [{ id: "L-1", task_id: "T-1", branch: "lane1" }],
    setup: [{ cmd: "node setup.mjs" }],
    checks: { verification: [{ cmd: "node verify.mjs" }] },
    reference_files: [
      { ac: "AC-1", files: ["ref.txt", "removed.txt"] },
      { ac: "AC-2", files: ["generated.txt"] },
    ],
  }));

  const run = spawnSync(process.execPath, [
    waveMerge, "--repo", repo, "--worktree", worktree, "--branch", "integ",
    "--manifest", manifest, "--out-dir", out, "--path-env", process.env.PATH,
  ], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(fs.readFileSync(path.join(out, "result.json"), "utf8"));
  assert.equal(result.setup[0].exit, 0);
  assert.equal(result.verification[0].exit, 0);

  const files = ["ref.txt", "removed.txt"].map((file) => ({
    path: file,
    sha256: sha(git("show", `${result.head_sha}:${file}`)),
  }));
  const digest = sha(files.map(({ path, sha256 }) => `${path}\0${sha256}\n`).join(""));
  assert.deepEqual(result.reference_digests, {
    "AC-1": { files, digest },
    "AC-2": { files: [{ path: "generated.txt", sha256: null }], digest: null },
  });
});
