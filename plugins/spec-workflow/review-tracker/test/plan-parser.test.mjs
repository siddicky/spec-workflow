import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, initGitRepo, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-plan-");
after(env.cleanup);

const { parsePlan, planRepos, declaredPaths, deliversAcs, waivedAcIds, splitMergeChecks } = await import("../server/impl.mjs");
const {
  parseSpecContracts,
  parseSpecAssumptions,
  contractSha256,
  assumptionsSha256,
  contractCoverage,
  classifyContractChanges,
  classifyAssumptionChanges,
  undefinedAssumptionIds,
} = await import("../server/contract.mjs");
const { carries } = await import("../server/obligations.mjs");

const PREVIEW_PLAN = path.join(PLUGIN_ROOT, "skills", "spec-flow", "scripts", "preview_plan.mjs");
const EDIT_PLAN = path.join(PLUGIN_ROOT, "skills", "spec-ralplan", "scripts", "edit-plan.mjs");

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

describe("parsePlan and planRepos", () => {
  test("parses valid single-repo plan with steps, ACs, pins, and Verification", () => {
    const repo = initGitRepo(path.join(env.root, "single"), {
      "README.md": "hello\n",
      "src/lib.mjs": "export const x = 1;\n",
    });
    const plan = [
      "# Demo plan",
      "> Status: APPROVED by user on 2026-12-01",
      "",
      "## Steps",
      "",
      "1. **Add feature.**",
      "   Files: `src/feature.mjs`, `test/feature.test.mjs`.",
      "   Depends on: none",
      "   Builds on: `src/lib.mjs`",
      "2. **Wire CLI.**",
      "   Files: `src/cli.mjs`.",
      "   Depends on: Step 1",
      "   Builds on: `src/feature.mjs`",
      "",
      "## AC trace table",
      "",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 1 | [static_assertion] [new] `test -f src/feature.mjs` |",
      "| AC-2 | 1, 2 | [static_assertion] [existing] `test -s README.md` |",
      "",
      "## Pins",
      "",
      "- P-1.1 Returns expected value for normal input.",
      "",
      "## Verification",
      "",
      "- `test -f README.md`",
    ].join("\n");

    const parsed = parsePlan(plan, process.env.PATH, repo.dir, null, repo.head());
    assert.deepEqual(parsed.problems, []);
    assert.equal(parsed.tasks.length, 2);
    assert.deepEqual(parsed.tasks[1].depends_on, ["T-1"]);
    assert.equal(parsed.verification.length, 1);
    assert.equal(parsed.mergeChecks.length, 1);
    assert.equal(parsed.mergeChecks[0].ac, "AC-2");
    assert.ok(parsed.acs.some((a) => a.ac === "AC-1" && a.pins?.length === 1));
    assert.ok(declaredPaths("Files: `src/a.mjs`, `src/b.mjs`.").includes("src/a.mjs"));
  });

  test("planRepos preserves underscore aliases and parsePlan supports multi-repo plans", () => {
    const ws = path.join(env.root, "ws-plan");
    const admin = initGitRepo(path.join(ws, "admin_v2"), { "README.md": "a\n" });
    const api = initGitRepo(path.join(ws, "api"), { "README.md": "b\n" });
    const plan = [
      "# Multi",
      "> Status: APPROVED by user on 2026-12-01",
      "",
      "## Repos",
      "",
      "- `admin_v2` — admin app",
      "- `api` — backend API",
      "",
      "## Steps",
      "",
      "1. **Admin UI.** Files: `src/ui.mjs`.",
      "   Depends on: none",
      "   Repo: admin_v2",
      "2. **API route.** Files: `src/route.mjs`.",
      "   Depends on: none",
      "   Repo: api",
      "",
      "## AC trace table",
      "",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 1 | [static_assertion] [new] `test -f src/ui.mjs` |",
      "| AC-2 | 2 | [static_assertion] [new] `test -f src/route.mjs` |",
    ].join("\n");

    const pr = planRepos(plan);
    assert.deepEqual(pr, { aliases: ["admin_v2", "api"], problems: [] });
    const parsed = parsePlan(plan, process.env.PATH, null, { root: ws, repos: { admin_v2: admin.dir, api: api.dir } }, { admin_v2: admin.head(), api: api.head() });
    assert.deepEqual(parsed.problems, []);
    assert.deepEqual(parsed.repos, ["admin_v2", "api"]);
    assert.deepEqual(parsed.tasks.map((t) => t.repo), ["admin_v2", "api"]);
  });

  test("Builds on: rejects missing paths and accepts transitive upstream declarations", () => {
    const repo = initGitRepo(path.join(env.root, "builds-on"), { "README.md": "ok\n", "src/base.mjs": "export {};\n" });
    const bad = [
      "# Bad",
      "## Steps",
      "1. **Step.** Files: `src/a.mjs`.",
      "   Depends on: none",
      "   Builds on: `src/does-not-exist.mjs`",
      "## AC trace table",
      "| AC | Delivering step | Verified by |",
      "| AC-1 | 1 | [static_assertion] [new] `test -f src/a.mjs` |",
    ].join("\n");
    const parsedBad = parsePlan(bad, process.env.PATH, repo.dir, null, repo.head());
    assert.ok(parsedBad.problems.some((p) => p.includes("does-not-exist.mjs")), JSON.stringify(parsedBad.problems));

    const good = [
      "# Good",
      "## Steps",
      "1. **Create.**",
      "   Files: `src/a.mjs`.",
      "   Depends on: none",
      "   Builds on: `src/base.mjs`",
      "2. **Middle.**",
      "   Files: `src/b.mjs`.",
      "   Depends on: Step 1",
      "3. **Leaf.**",
      "   Files: `src/c.mjs`.",
      "   Depends on: Step 2",
      "   Builds on: `src/a.mjs`",
      "## AC trace table",
      "| AC | Delivering step | Verified by |",
      "| AC-1 | 3 | [static_assertion] [new] `test -f src/c.mjs` |",
    ].join("\n");
    const parsedGood = parsePlan(good, process.env.PATH, repo.dir, null, repo.head());
    assert.deepEqual(parsedGood.problems, []);
  });

  test("escaped prose backticks do not hijack Verification command parsing", () => {
    const repo = initGitRepo(path.join(env.root, "escaped-ticks"));
    const cmd = "./scripts/check.sh";
    const plan = [
      "## Steps",
      "### Step 1. Add script",
      "Depends on: none",
      "Files: `scripts/check.sh`",
      "## AC trace table",
      "| AC | Delivering step | Verified by |",
      "| AC-1 | 1 | [static_assertion] `test -f scripts/check.sh` |",
      "## Verification",
      `- Run the \\\`check\\\` with \`${cmd}\``,
    ].join("\n");
    const parsed = parsePlan(plan, process.env.PATH, repo.dir, null, repo.head());
    assert.deepEqual(parsed.problems, []);
    assert.equal(parsed.verificationObligations.length, 1);
    assert.equal(parsed.verificationObligations[0].cmd, cmd);
    assert.equal(parsed.verificationObligations[0].state, "deferred");
  });

  test("splitMergeChecks, deliversAcs, and waivedAcIds", () => {
    const state = {
      tasks: [
        { id: "T-1", source: "plan", status: "active", ac_refs: ["AC-1"] },
        { id: "T-2", source: "plan", status: "done", ac_refs: ["AC-2"] },
        { id: "T-3", source: "plan", status: "skipped", ac_refs: ["AC-3"] },
      ],
      lanes: [],
      merge_checks: [
        { ac: "AC-1", cmd: "test -f a" },
        { ac: "AC-2", cmd: "test -f b" },
        { ac: "AC-3", cmd: "test -f c" },
      ],
      waived_checks: [{ ac: "AC-3", cmd: "test -f c" }],
    };
    const { run, deferred } = splitMergeChecks(state);
    assert.deepEqual(run.map((c) => c.ac), ["AC-2", "AC-3"]);
    assert.deepEqual(deferred.map((c) => c.ac), ["AC-1"]);
    assert.deepEqual(deliversAcs(state.tasks[2]), []);
    assert.deepEqual([...waivedAcIds(state)], ["AC-3"]);
  });
});

describe("contract and assumptions parsing", () => {
  test("parses contracts, computes stable hashes, checks coverage, and classifies changes", () => {
    const spec = [
      "# Spec",
      "## Acceptance criteria",
      "- AC-1: Charge succeeds once.",
      "## Assumptions",
      "```assumptions",
      "A-1:",
      "  claim: Provider supports idempotency keys.",
      "  check: curl --version",
      "```",
      "## Contracts",
      "```contract",
      "ac: AC-1",
      "requires:",
      "  R1: amount > 0",
      "ensures:",
      "  E1: single charge recorded",
      "invariants:",
      "  I1: balance >= 0",
      "assumes: [A-1]",
      "```",
    ].join("\n");

    const parsed = parseSpecContracts(spec);
    assert.deepEqual(parsed.problems, []);
    assert.ok(parsed.contracts["AC-1"]);
    const assumptions = parseSpecAssumptions(spec);
    assert.deepEqual(assumptions.problems, []);
    assert.ok(assumptions.assumptions["A-1"]);
    assert.deepEqual(undefinedAssumptionIds(parsed.contracts, assumptions.assumptions), []);
    assert.equal(contractSha256(parsed.contracts), contractSha256(parsed.contracts));
    assert.equal(assumptionsSha256(assumptions.assumptions), assumptionsSha256(assumptions.assumptions));

    const cov = contractCoverage(parsed.contracts, [
      { id: "P-1.1", text: "[AC-1.R1, AC-1.E1] handles valid charge" },
    ]);
    assert.deepEqual(cov.unknown, []);
    assert.ok(cov.unmapped.some((u) => u.id === "AC-1.I1"), JSON.stringify(cov.unmapped));

    const changes = classifyContractChanges(parsed.contracts, {});
    assert.equal(changes[0].kind, "contract_removed");
    assert.equal(changes[0].disposition, "block");

    const aChanges = classifyAssumptionChanges(assumptions.assumptions, {}, parsed.contracts);
    assert.equal(aChanges[0].kind, "assumption_removed");
    assert.equal(aChanges[0].disposition, "block");
  });
});

describe("obligations carry-forward", () => {
  test("carries evidence until a later final merge touches a dependency path", () => {
    const merges = [
      { head_sha: "h1", final: true, changed_paths: ["src/a.mjs"] },
      { head_sha: "h2", final: true, changed_paths: ["docs/notes.md"] },
      { head_sha: "h3", final: true, changed_paths: ["src/sub/b.mjs"] },
    ];
    assert.deepEqual(carries("h1", ["src/"], merges.slice(0, 2), "h2"), { ok: true });
    const invalidated = carries("h1", ["src/"], merges, "h3");
    assert.equal(invalidated.ok, false);
    assert.ok(Array.isArray(invalidated.invalidated_by) && invalidated.invalidated_by.length > 0);
    assert.equal(carries("unknown", ["src/"], merges, "h3").ok, false);
  });
});

describe("preview_plan and edit-plan CLIs", () => {
  test("preview_plan reports parsed plan inside a repo and exits cleanly outside git", () => {
    const repo = initGitRepo(path.join(env.root, "preview-repo"));
    const planFile = path.join(repo.dir, "demo.plan.md");
    fs.writeFileSync(
      planFile,
      "# p\n> Status: APPROVED by user on 2026-12-01\n\n## Steps\n1. **Do it.** Files: `src/x.mjs`.\n   Depends on: none\n\n## AC trace table\n| AC | Delivering step | Verified by |\n| AC-1 | 1 | [static_assertion] [new] `test -f src/x.mjs` |\n",
    );
    const ok = spawnSync(process.execPath, [PREVIEW_PLAN, planFile], { encoding: "utf8", env: cleanChildEnv() });
    assert.equal(ok.status, 0, ok.stderr);
    const json = JSON.parse(ok.stdout);
    assert.deepEqual(json.problems, []);
    assert.deepEqual(json.wave_1, ["T-1"]);

    const nogit = path.join(env.root, "nogit-dir");
    fs.mkdirSync(nogit, { recursive: true });
    const badPlan = path.join(nogit, "p.plan.md");
    fs.writeFileSync(badPlan, "# p\n");
    const fail = spawnSync(process.execPath, [PREVIEW_PLAN, badPlan], {
      cwd: nogit,
      encoding: "utf8",
      env: cleanChildEnv({ GIT_CEILING_DIRECTORIES: env.root }),
    });
    assert.notEqual(fail.status, 0);
    assert.equal(fail.stderr.trim().split("\n").length, 1);
    assert.doesNotMatch(fail.stderr, /^\s+at |node:internal/m);
  });

  test("edit-plan applies snapshot-checked edits atomically and refuses stale snapshots", () => {
    const file = path.join(env.root, "editable.plan.md");
    const initial = "# Plan\n\n## Steps\n\n1. **Old.** Files: `a.txt`.\n";
    fs.writeFileSync(file, initial);
    const snap = sha256(initial);

    const ok = spawnSync(process.execPath, [EDIT_PLAN, file], {
      input: JSON.stringify({ snapshot: snap, edits: [{ heading: "## Steps", before: "**Old.**", after: "**New.**" }] }),
      encoding: "utf8",
      env: cleanChildEnv(),
    });
    assert.equal(ok.status, 0, ok.stderr);
    const nextSnap = JSON.parse(ok.stdout).snapshot;
    assert.notEqual(nextSnap, snap);
    assert.match(fs.readFileSync(file, "utf8"), /\*\*New\.\*\*/);

    const stale = spawnSync(process.execPath, [EDIT_PLAN, file], {
      input: JSON.stringify({ snapshot: snap, edits: [{ heading: "## Steps", before: "**New.**", after: "**Again.**" }] }),
      encoding: "utf8",
      env: cleanChildEnv(),
    });
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /changed/i);
  });
});
