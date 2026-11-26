// The one decision of where a deployment comes from (Orb.deploymentSource), table-driven: the only input that decides the
// source is whether the repo has an approved recipe. Rows: the run's context; columns: approved, unapproved, no recipe.
// A new-rules build has no source but the approved recipe (it is refused otherwise); every other context falls back to
// Compose discovery with no hash. An inline recipe or compose_file is refused wherever a recipe is approved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { loadRecipe } from "../server/environment.mjs";
import { approvedEnvironment, targetEnvironment, deploymentSource, ONLY_SOURCE } from "../server/orbstack.mjs";
import { tmpRoot, makeRepo, write } from "./helpers/realign.mjs";

const sha = (text) => createHash("sha256").update(text).digest("hex");

const CONTEXTS = {
  "new-rules build": { workspace: false, aliases: true, options: (hash) => ({ strict: true, expectedHash: hash }) },
  "old-rules build": { workspace: false, aliases: true, options: () => ({}) },
  "review": { workspace: false, aliases: true, options: () => ({}) },
  "workspace review saved without aliases": { workspace: true, aliases: false, options: () => ({}) },
};
const STATES = { approved: "approved", unapproved: "unapproved", "no recipe": "none" };

for (const [context, c] of Object.entries(CONTEXTS)) {
  for (const [state, recipe] of Object.entries(STATES)) {
    test(`source table: ${context}, ${state} recipe`, () => {
      const root = tmpRoot("rt-source-table-");
      const stateDir = path.join(root, "state");
      let repo, environment, hash;
      if (c.workspace) {
        const ws = path.join(root, "ws");
        write(path.join(ws, ".spec-workspace.json"), { id: "table" });
        repo = makeRepo(ws, "app", { stateDir, recipe });
        environment = targetEnvironment(stateDir, { repos: [{ dir: repo, rel: "app" }] });
        if (recipe === "approved") hash = sha(`app:${loadRecipe(repo).sha256}`);
      } else {
        repo = makeRepo(root, "repo", { stateDir, recipe });
        environment = context === "review"
          ? targetEnvironment(stateDir, { repos: [{ dir: repo, rel: "." }] })
          : approvedEnvironment(stateDir, [{ alias: "repo", repo, rel: "." }]);
        if (recipe === "approved") hash = loadRecipe(repo).sha256;
      }
      const options = c.options(hash);
      if (recipe === "approved") {
        const decision = deploymentSource(environment, options);
        assert.equal(decision.source, "recipe");
        assert.equal(decision.environment.environment_sha256, hash);
        assert.throws(() => deploymentSource(environment, { ...options, given: true }), (err) => err.message === ONLY_SOURCE);
      } else if (context === "new-rules build") {
        assert.throws(() => deploymentSource(environment, options), /not approved/);
        assert.throws(() => deploymentSource(environment, { ...options, given: true }), /not approved/);
      } else {
        const decision = deploymentSource(environment, options);
        assert.deepEqual(decision, { source: "discover" });
        // discovery is untouched by what the call or the run's runtime carried
        assert.deepEqual(deploymentSource(environment, { ...options, given: true }), { source: "discover" });
      }
    });
  }
}

test("source table: a new-rules build whose recipe was approved again with other content is told to start a new build", () => {
  const root = tmpRoot("rt-source-table-");
  const stateDir = path.join(root, "state");
  const repo = makeRepo(root, "repo", { stateDir });
  const environment = approvedEnvironment(stateDir, [{ alias: "repo", repo, rel: "." }]);
  assert.throws(() => deploymentSource(environment, { strict: true, expectedHash: "0".repeat(64) }), /start a new build/);
});

test("source table: an approved workspace whose aliases cannot be derived fails, naming the repo", () => {
  const root = tmpRoot("rt-source-table-");
  const stateDir = path.join(root, "state");
  const repo = makeRepo(path.join(root, "loose"), "app", { stateDir });
  assert.throws(() => targetEnvironment(stateDir, { repos: [{ dir: repo, rel: "app" }] }), /alias of app/);
});

// Once any repo of the target has an approved recipe the decision is "approved": every failure to build that source is a
// refusal that names the problem, never Compose discovery (and never an inline recipe or a compose_file).
const APPROVED_FAILURES = {
  "two approved recipes define the same service": {
    setup: (root, stateDir) => ({ alpha: makeRepo(root, "alpha", { stateDir }), beta: makeRepo(root, "beta", { stateDir }) }),
    message: /service name web is defined by both alpha and beta/,
  },
  "one checkout under two aliases": {
    setup: (root, stateDir) => {
      const app = makeRepo(root, "app", { stateDir });
      write(path.join(root, ".spec-workspace.json"), { id: "table", repos: { alternate: "app" } });
      return { alternate: app, app };
    },
    message: /service name web is defined by both alternate and app/,
    // saved without aliases: recovery refuses, naming both aliases and the checkout, and keeps the collision
    savedMessage: /aliases app and alternate both name the checkout \S*app\b.*service name web is defined by both alternate and app/,
  },
  "one repo approved, the other not": {
    setup: (root, stateDir) => ({ alpha: makeRepo(root, "alpha", { stateDir }), beta: makeRepo(root, "beta", { stateDir, recipe: "unapproved" }) }),
    message: /beta: .*no approval record/,
  },
  "one repo approved, the other has no recipe": {
    setup: (root, stateDir) => ({ alpha: makeRepo(root, "alpha", { stateDir }), beta: makeRepo(root, "beta", { stateDir, recipe: "none" }) }),
    message: /beta: /,
  },
};

for (const [name, row] of Object.entries(APPROVED_FAILURES)) {
  for (const [context, options] of Object.entries({ review: {}, "old-rules build": {}, "new-rules build": { strict: true, expectedHash: "0".repeat(64) } })) {
    for (const given of [false, true]) {
      test(`source table: ${context}, ${name}${given ? ", with a compose_file" : ""}`, () => {
        const root = tmpRoot("rt-source-table-");
        const stateDir = path.join(root, "state");
        const ws = path.join(root, "ws");
        write(path.join(ws, ".spec-workspace.json"), { id: "table" });
        const repos = row.setup(ws, stateDir);
        const target = { repos: Object.entries(repos).map(([alias, dir]) => ({ alias, dir, rel: alias })) };
        const environment = targetEnvironment(stateDir, target);
        assert.equal(environment.approved, false);
        assert.throws(() => deploymentSource(environment, { ...options, given }), row.message);
        // the aliases a review saved without them gets from the workspace marker take the same path
        const saved = targetEnvironment(stateDir, { repos: target.repos.map(({ dir, rel }) => ({ dir, rel })) });
        assert.throws(() => deploymentSource(saved, { ...options, given }), row.savedMessage ?? row.message);
      });
    }
  }
}
