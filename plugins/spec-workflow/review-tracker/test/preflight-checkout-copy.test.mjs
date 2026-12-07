import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commandClaim } from "../server/orbstack.mjs";
import { git, installFakeDocker, makeRepo, runtimeFor, tmpRoot, write } from "./helpers/realign.mjs";

test("P-1.1 a checkout-only draft does not make the script runnable at the base", async (t) => {
  const root = tmpRoot("rt-preflight-checkout-copy-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stateDir = path.join(root, "state");
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  Object.assign(process.env, {
    HOME: home,
    TMPDIR: root,
    REVIEW_TRACKER_NO_STDIO: "1",
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
  });
  const { tools } = await import("../server/review-tracker.mjs");
  const repo = makeRepo(root, "repo", { stateDir });
  const relativeScript = "scripts/x/check.sh";
  const script = `bash ${relativeScript}`;
  const typecheck = "npm run typecheck";
  write(path.join(repo, relativeScript), "exit 0\n");
  assert.equal(git(repo, "ls-tree", "HEAD", "--", relativeScript), "");
  assert.equal(git(repo, "status", "--porcelain", "--untracked-files=all"), `?? ${relativeScript}`);

  const plan = path.join(root, "incident.plan.md");
  write(plan, [
    "# Incident fixture", "> Status: APPROVED by user on 2026-12-04", "",
    "## Steps", "", "### Step 1. Add the check script", "Depends on: none",
    `Files: \`src/f1.txt\`, \`${relativeScript}\``, "",
    "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
    "| AC-1 | 1 | [static_assertion] [new] `test -f src/f1.txt` |", "",
    "## Verification", "", `- \`${typecheck}\``, `- \`${script}\``, "",
  ].join("\n"));

  const typeClaim = commandClaim(typecheck);
  const scriptClaim = commandClaim(script);
  const docker = installFakeDocker(root, { exec: [
    { when: `echo ${typeClaim}: ok`, status: 2, stdout: "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.\n" },
    { when: `echo ${scriptClaim}: ok`, status: 127, stderr: `bash: ${relativeScript}: No such file or directory\n` },
  ] });
  const result = await tools.preflight_impl_run.run({
    repo, plan_path: plan, path_env: process.env.PATH, qa_mcp_servers: { playwright: null },
    preflight_verification: true, runtime: runtimeFor(["AC-1", typeClaim, scriptClaim]),
  });

  const rowFor = (cmd) => result.environment?.find((row) => row.kind === "verification" && row.item === cmd);
  assert.equal(rowFor(typecheck)?.disposition, "baseline-captured", JSON.stringify(result));
  const deferred = rowFor(script);
  assert.equal(deferred?.disposition, "deferred", JSON.stringify(result));
  assert.deepEqual(deferred.waiting_on, ["T-1"]);
  assert.equal(deferred.ok, true);
  assert.equal(result.ready, true);
  const scriptExecs = docker.calls().filter((call) => call.sub === "exec" && call.argv.includes(`${scriptClaim}: ok`));
  assert.equal(scriptExecs.length, 0);
});
