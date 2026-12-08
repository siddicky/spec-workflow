import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

test("the checkout can load the tracker and route both workspace Verification commands", async () => {
  const server = "plugins/spec-workflow/review-tracker/server/";
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const lock = JSON.parse(git("show", "HEAD:" + server + "package-lock.json"));
  const shipped = new Set(
    git("ls-tree", "-r", "--name-only", "HEAD", "--", server + "node_modules").trim().split("\n"),
  );
  const missingPackages = Object.keys(lock.packages)
    .filter((dir) => dir.startsWith("node_modules/") && !shipped.has(server + dir + "/package.json"));
  const plan = [
    "## Repos", "- `api` — the API", "- `web` — the web UI",
    "## Steps", "### Step 1. API", "Depends on: none", "Repo: api", "Files: `a.txt`",
    "### Step 2. Web", "Depends on: none", "Repo: web", "Files: `b.txt`",
    "## AC trace table", "| AC | Delivering step | Verified by |", "|---|---|---|",
    "| AC-1 | 1 | [static_assertion] `test -f a.txt` |",
    "| AC-2 | 2 | [static_assertion] `test -f b.txt` |",
    "## Verification", "- [api] `npm run typecheck`", "- [web] `npm run typecheck`",
    "", "## Links", "", "[api]: docs/api.md",
  ].join("\n");

  let routed;
  try {
    const { parsePlan } = await import("../server/impl.mjs");
    const repo = process.cwd();
    const parsed = parsePlan(plan, process.env.PATH, null, {
      repos: { api: repo, web: repo },
    }, { api: "HEAD", web: "HEAD" });
    routed = parsed.verificationObligations.map(({ cmd, claim }) => ({ cmd, claim }));
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND" || missingPackages.length === 0) throw error;
    routed = error.message;
  }

  const { commandClaim } = await import("../server/orbstack.mjs");
  const expected = ["SR_REPO=api npm run typecheck", "SR_REPO=web npm run typecheck"];
  assert.deepEqual({ missingPackages, routed }, {
    missingPackages: [],
    routed: expected.map((cmd) => ({ cmd, claim: commandClaim(cmd) })),
  });
});
