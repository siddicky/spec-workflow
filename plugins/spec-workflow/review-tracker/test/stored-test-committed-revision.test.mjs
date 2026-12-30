import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { git, makeRepo, read, tmpRoot, write } from "./helpers/realign.mjs";

const dirOf = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const source = `import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
test("uses fixed behavior", () => assert.equal(fs.readFileSync("README.md", "utf8"), "fixed"));
`;
const check = { ac: "AC-1", cmd: "printf fixed > README.md", check_kind: "static_assertion" };

for (const stage of ["lane", "merge"]) {
  test(`stored test on the ${stage} judges the committed code`, (t) => {
    let root;
    t.after(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });
    root = tmpRoot("stored-revision-");
    const repo = makeRepo(root, "repo", { recipe: "none" });
    const base = git(repo, "rev-parse", "HEAD");
    const out = path.join(root, "out");
    const wt = path.join(root, "worktree");
    const content_file = path.join(root, "R-1.src");
    write(content_file, source);
    const stored = {
      id: "R-1", name: "T-1/R-1", status: "verified", behaviour: "README has old behavior",
      file: "test/reviewed.test.mjs", cmd: "node --test test/reviewed.test.mjs",
      reviewed_sha: base, content_file, content_sha256: createHash("sha256").update(source).digest("hex"),
      failed_tests: ["uses fixed behavior"], tracker: path.join(root, "tracker.json"),
    };
    const env = { ...process.env, SPEC_RALPH_EXECUTOR_CMD: "printf delivered > delivered.txt" };
    delete env.NODE_TEST_CONTEXT;
    let bin;
    let flags;
    if (stage === "lane") {
      write(path.join(root, "prompt.md"), "Make the fix.\n");
      write(path.join(root, "checks.json"), [check]);
      write(path.join(root, "repros.json"), { judge: "host", repros: [stored] });
      bin = "lane-iter";
      flags = ["--branch", "lane", "--base", base, "--try-base", base, "--iter", "1",
        "--prompt-file", path.join(root, "prompt.md"), "--checks-file", path.join(root, "checks.json"),
        "--repros-file", path.join(root, "repros.json"), "--test-lifecycle", "1",
        "--hooks-dir", dirOf("../hooks/no-push")];
    } else {
      git(repo, "branch", "integration", base);
      git(repo, "checkout", "-qb", "lane");
      write(path.join(repo, "delivered.txt"), "delivered");
      git(repo, "add", "delivered.txt");
      git(repo, "commit", "-qm", "deliver unrelated change");
      git(repo, "checkout", "-q", "main");
      const manifest = path.join(root, "manifest.json");
      write(manifest, { wave: 1, test_lifecycle: true, lanes: [{ id: "L-1", branch: "lane" }],
        checks: { local: [check], stored_tests: [{ cmd: stored.cmd, lane: "L-1",
          repro: stored.name, test: stored }] } });
      bin = "wave-merge";
      flags = ["--branch", "integration", "--manifest", manifest, "--attribute", "0"];
    }
    const processResult = spawnSync(process.execPath, [dirOf(`../bin/${bin}.mjs`),
      "--repo", repo, "--worktree", wt, "--out-dir", out, "--path-env", process.env.PATH,
      ...flags], { env, encoding: "utf8" });
    assert.equal(processResult.status, 0, processResult.stderr);
    const result = read(path.join(out, "result.json"));
    const rows = stage === "lane" ? result.checks : result.merge_checks;
    const row = rows.find(({ repro }) => repro === (stage === "lane" ? stored.id : stored.name));
    assert.equal(git(repo, "show", `${result.head_sha}:README.md`), "base");
    assert.equal(row.commit, result.head_sha);
    assert.notEqual(row.exit === 0 && row.acceptance_valid !== false, true);
  });
}
