import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git, makeRepo, read, write } from "./helpers/realign.mjs";

test("P-13.6 attribution uses the changed paths of the checked-out revisions", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".attr-changed-files-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ws = path.join(root, "merge");
  const repos = [["api", "src/a.ts"], ["web", "lib/b.ts"]].map(([alias, changed], i) => {
    const repo = makeRepo(root, alias, { recipe: "none" });
    const changed_from = git(repo, "rev-parse", "HEAD");
    git(repo, "branch", "integration");
    git(repo, "checkout", "-b", "lane");
    write(path.join(repo, changed), "changed\n");
    git(repo, "add", changed);
    git(repo, "commit", "-qm", "change one file");
    return {
      alias, repo, changed_from, worktree: path.join(ws, alias), branch: "integration",
      lanes: [{ id: `L-${i + 1}`, branch: "lane" }],
    };
  });
  const cmd = `SR_REPO=api sh -c 'if grep -Fxq src/a.ts "$SPEC_RALPH_CHANGED_FILES"; then echo "not ok 1 - changed API check"; exit 1; fi'`;
  const manifest = path.join(root, "manifest.json");
  const out = path.join(root, "out");
  write(manifest, { wave: 1, lanes: [], repos, checks: { verification: [{ cmd }] } });

  const runner = fileURLToPath(new URL("../bin/wave-merge.mjs", import.meta.url));
  const ran = spawnSync(process.execPath, [
    runner, "--workspace-root", ws, "--manifest", manifest, "--out-dir", out,
    "--path-env", process.env.PATH,
  ], { encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  const [row] = read(path.join(out, "result.json")).verification;
  assert.equal(row.exit, 1);
  assert.deepEqual(row.attribution.introduced_by, ["api"], JSON.stringify(row.attribution));
});
