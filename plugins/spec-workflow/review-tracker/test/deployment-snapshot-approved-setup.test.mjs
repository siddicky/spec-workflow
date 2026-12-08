// A deployment's clean setup run uses the approved recipe's setup_cmds and secret_files (passed by the deployment), not the
// recipe file a lane's worktree holds, which a lane may have edited without approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { snapshot } from "../server/orbstack.mjs";
import { git, makeRepo, tmpRoot, write } from "./helpers/realign.mjs";

const tool = (name) => `mkdir -p node_modules/.bin && printf '#!/bin/sh\\necho ${name}\\n' > node_modules/.bin/${name} && chmod +x node_modules/.bin/${name}`;

test("a deployment's setup output comes from the approved setup commands, not the worktree's recipe file", (t) => {
  const root = tmpRoot("rt-snapshot-approved-setup-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = makeRepo(root, "repo", {
    stateDir: path.join(root, "state"),
    files: { ".gitignore": "/node_modules/\n.env\n", "src/index.js": "" },
    recipeOverrides: { setup_cmds: [tool("unapproved")] },
  });
  const tree = path.join(root, "lane");
  git(repo, "worktree", "add", "-q", "--detach", tree);
  write(path.join(tree, ".env"), "token=fixture\n");

  const approved = { ".": { setup_cmds: [`test -s .env && ${tool("approved")}`], secret_files: [".env"] } };
  const deployed = path.join(root, "source");
  snapshot([{ dir: tree, exclude: [path.join(tree, ".env")] }], deployed, { setupOutput: approved });
  assert.equal(fs.existsSync(path.join(deployed, "node_modules/.bin/approved")), true, "the approved setup ran, with the secret file present");
  assert.equal(fs.existsSync(path.join(deployed, "node_modules/.bin/unapproved")), false);
  assert.equal(fs.existsSync(path.join(deployed, ".env")), false, "a secret file never enters the snapshot");
  assert.equal(fs.existsSync(path.join(tree, "node_modules")), false, "setup did not run in the worktree");
});
