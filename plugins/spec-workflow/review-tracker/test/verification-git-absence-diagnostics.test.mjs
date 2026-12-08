import assert from "node:assert/strict";
import { test } from "node:test";
import { gitAbsent } from "../server/orbstack.mjs";

test("P-13.4 Git's diff warning identifies absent repository history", () => {
  assert.equal(gitAbsent({
    exit: 129,
    text: "warning: Not a git repository. Use --no-index to compare two paths outside a working tree",
    argv: ["git", "diff", "--name-only", "HEAD"],
  }), true);
});

test("a successful pipeline still reports the fatal Git diagnostic", () => {
  assert.equal(gitAbsent({
    exit: 0,
    text: "changed-paths-ok\nfatal: not a git repository (or any of the parent directories): .git",
    argv: ["sh", "-c", "git rev-parse --show-toplevel | sort; echo changed-paths-ok"],
  }), true);
});
