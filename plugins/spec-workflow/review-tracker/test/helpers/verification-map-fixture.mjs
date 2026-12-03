// Fixtures for the verification-map tests (S03): a git repo with an approved recipe, a fixture app and helper, a valid manifest
// for the feature `fixture-create`, the R2 commits that break it in each way the classifier must tell apart, and the stateful
// fake `docker` (test/fixtures/fake-docker-vmap/docker).
//
// Every directory is made under the `root` the caller passes (a tmpRoot); nothing is written to the working directory.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { makeRepo, write, read, git } from "./realign.mjs";
import { MAP_DIR, MAP_FILE } from "../../server/verification-map.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FAKE_VMAP_DOCKER = path.join(HERE, "../fixtures/fake-docker-vmap/docker");
export const PROJECT_LABEL = "com.docker.compose.project";
export const FIXTURE_FEATURE = "fixture-create";
export const FIXTURE_ITEM = "x";
// printed by the helper on every call; no step expects it, so it must never reach a record or a bundle (P-4.5)
export const RAW_SENTINEL = "RAW-OUTPUT-SENTINEL";
export const HELPER_PATH = "vmap/drive.mjs";

export const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

// ---- the fixture app and its helper (committed in the repo)

export const APP_SOURCE = `import fs from "node:fs";
import path from "node:path";
const [cmd, name] = process.argv.slice(2);
if (cmd !== "create" || !name) { console.error("usage: app.mjs create <name>"); process.exit(2); }
fs.mkdirSync(path.join(process.cwd(), ".data"), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), ".data", name + ".json"), JSON.stringify({ name }) + "\\n");
console.log("created " + name);
`;

export const HELPER_SOURCE = `import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
const ITEM = "${FIXTURE_ITEM}";
const file = path.join(process.cwd(), ".data", ITEM + ".json");
const state = () => (fs.existsSync(file) ? "present" : "absent");
console.log("${RAW_SENTINEL}");
const commands = {
  doctor: () => console.log("fixture-helper: ready"),
  precondition: () => console.log("fixture-helper: precondition ok"),
  before: () => console.log("item file: " + state()),
  drive: () => {
    const r = spawnSync("node", ["app.mjs", "create", ITEM], { encoding: "utf8" });
    process.stdout.write(r.stdout ?? "");
    process.exit(r.status ?? 1);
  },
  after: () => console.log("item file: " + state()),
  visible: () => console.log(fs.existsSync(file) ? "item visible: " + ITEM : "item visible: no"),
  cleanup: () => console.log("fixture-helper: cleanup ok"),
};
const run = commands[process.argv[2]];
if (!run) { console.error("unknown subcommand"); process.exit(2); }
run();
`;

// ---- the manifest

const node = (sub) => ["node", HELPER_PATH, sub];
const step = (name, sub, expected, observation, extra = {}) => ({ name, service: "app", argv: node(sub), expected, observation, ...extra });

// A valid manifest for the feature `fixture-create`: one doctor step, a precondition and an action in Drive, a two-sided side
// effect (`item-file`) and a visible step that declares the file Drive created as its artifact (it only reads it).
export function fixtureManifest({ helperSha = sha256(HELPER_SOURCE), services = ["app"] } = {}) {
  return {
    schema_version: 1,
    features: [{
      id: FIXTURE_FEATURE,
      title: "Create an item",
      covers: ["the app creates an item and shows it"],
      source_paths: ["app.mjs", HELPER_PATH],
      procedure_doc: `features/${FIXTURE_FEATURE}.md`,
      helpers: [{ path: HELPER_PATH, sha256: helperSha }],
      launch: { services },
      doctor: [step("helper-ready", "doctor", "fixture-helper: ready", "the helper runs in the deployment")],
      drive: [
        step("precondition-ready", "precondition", "fixture-helper: precondition ok", "the app is ready to create an item", { kind: "precondition" }),
        step("create-item", "drive", `created ${FIXTURE_ITEM}`, "the app reports the item as created", { kind: "action" }),
      ],
      evidence: [
        step("item-file-before", "before", "item file: absent", "the item file does not exist before the action", { kind: "side_effect", phase: "before", effect: "item-file" }),
        step("item-file-after", "after", "item file: present", "the item file exists after the action", { kind: "side_effect", phase: "after", effect: "item-file" }),
        step("item-visible", "visible", `item visible: ${FIXTURE_ITEM}`, "the item is visible to the user", { kind: "visible", phase: "after", artifact_path: `.data/${FIXTURE_ITEM}.json` }),
      ],
      cleanup: [step("cleanup-note", "cleanup", "fixture-helper: cleanup ok", "the helper cleans up after itself")],
    }],
  };
}

export const PROCEDURE_DOC = `# Create an item

Run \`node vmap/drive.mjs drive\` in the app container. The app writes .data/x.json and prints "created x".
`;

export const mapFile = (repo) => path.join(repo, MAP_DIR, MAP_FILE);

// Write the manifest and its procedure docs (default: the fixture's own) into the repo's git-excluded map directory.
export function writeMap(repo, manifest, { docs = { [`features/${FIXTURE_FEATURE}.md`]: PROCEDURE_DOC } } = {}) {
  write(mapFile(repo), manifest);
  for (const [rel, text] of Object.entries(docs)) write(path.join(repo, MAP_DIR, rel), text);
  return mapFile(repo);
}

export const readMap = (repo) => read(mapFile(repo));

// A git repo on `main` with an approved one-service recipe (made through recordApproval by the shared makeRepo), the fixture
// app `app.mjs`, the tracked helper `vmap/drive.mjs`, and, unless `manifest: false`, a valid manifest for `fixture-create`.
// opts: {stateDir, services (default ["app"]), recipeOverrides, files, manifest (an object, a function of the default one, or false)}
// -> {repo, stateDir, manifest, helperSha}
export function makeMapRepo(root, name, opts = {}) {
  const stateDir = opts.stateDir ?? path.join(root, "state");
  const services = opts.services ?? ["app"];
  const repo = makeRepo(root, name, {
    stateDir,
    recipeOverrides: {
      compose: { services: Object.fromEntries(services.map((s) => [s, { build: { context: "." } }])) },
      services,
      ...opts.recipeOverrides,
    },
    files: { "app.mjs": APP_SOURCE, [HELPER_PATH]: HELPER_SOURCE, ...opts.files },
  });
  const helperSha = sha256(fs.readFileSync(path.join(repo, HELPER_PATH)));
  let manifest = fixtureManifest({ helperSha, services });
  if (typeof opts.manifest === "function") manifest = opts.manifest(manifest) ?? manifest;
  else if (opts.manifest && typeof opts.manifest === "object") manifest = opts.manifest;
  if (opts.manifest !== false) writeMap(repo, manifest);
  return { repo, stateDir, manifest, helperSha };
}

// ---- R2: the commits that break the fixture

// Commit a second revision that breaks the fixture in one way and return its sha. The manifest (outside git) is kept consistent
// with any helper change, so Doctor's helper check passes unless the test wants it to fail.
//   product    app.mjs fails, so the action step `create-item` fails: a product defect
//   silent     app.mjs prints "created x" but writes no file: the `item-file-after` evidence step fails
//   procedure  the helper's `precondition` entry point is renamed (digest updated in the manifest): the precondition step fails
//   setup      commits `vmap-setup-ok` (a recipe whose setup command is `test -f vmap-setup-ok` launches only from here on) and
//              also breaks the product, so a candidate here fails an action step while a control at the previous revision cannot launch
//   helper-product   a helper edit (digest updated in the manifest) together with the product break
export function commitBroken(repo, kind) {
  const appPath = path.join(repo, "app.mjs");
  const helperFile = path.join(repo, HELPER_PATH);
  const breakProduct = () => fs.writeFileSync(appPath, 'console.error("app is broken");\nprocess.exit(1);\n');
  const rehash = () => {
    const manifest = readMap(repo);
    const digest = sha256(fs.readFileSync(helperFile));
    for (const feature of manifest.features) for (const h of feature.helpers ?? []) if (h.path === HELPER_PATH) h.sha256 = digest;
    write(mapFile(repo), manifest);
  };
  if (kind === "product") breakProduct();
  else if (kind === "silent") fs.writeFileSync(appPath, 'console.log("created " + process.argv[3]);\n');
  else if (kind === "procedure") {
    fs.writeFileSync(helperFile, fs.readFileSync(helperFile, "utf8").replace("  precondition:", "  precheck:"));
    rehash();
  } else if (kind === "setup") {
    write(path.join(repo, "vmap-setup-ok"), "ok\n");
    breakProduct();
  } else if (kind === "helper-product") {
    fs.appendFileSync(helperFile, "// helper edited at R2\n");
    rehash();
    breakProduct();
  } else throw new Error(`unknown commitBroken kind ${kind}`);
  git(repo, "add", ".");
  git(repo, "commit", "-qm", `R2 ${kind}`);
  return git(repo, "rev-parse", "HEAD");
}

// ---- the stateful fake docker

// Put a copy of the fake first on PATH with its control, registry and call log beside it.
// -> {dir, bin, setControl, control, calls, registry, setRegistry, seedForeign, seedOther, violations, restore}
export function installVmapDocker(root, control = {}) {
  const dir = path.join(root, "fake-bin-vmap");
  fs.mkdirSync(dir, { recursive: true });
  const bin = path.join(dir, "docker");
  fs.copyFileSync(FAKE_VMAP_DOCKER, bin);
  fs.chmodSync(bin, 0o755);
  const controlFile = path.join(dir, "control.json");
  const callsFile = path.join(dir, "calls.jsonl");
  const registryFile = path.join(dir, "registry.json");
  write(controlFile, control);
  const originalPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${originalPath}`;
  const registry = () => (fs.existsSync(registryFile) ? JSON.parse(fs.readFileSync(registryFile, "utf8")) : { containers: [], volumes: [], networks: [], projects: {} });
  const setRegistry = (r) => write(registryFile, { containers: [], volumes: [], networks: [], projects: {}, ...r });
  const calls = () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return {
    dir,
    bin,
    callsFile,
    control: () => JSON.parse(fs.readFileSync(controlFile, "utf8")),
    setControl: (c) => write(controlFile, c),
    calls,
    registry,
    setRegistry,
    violations: () => calls().filter((c) => c.violation),
    // another Compose project's resources, marked foreign: any exec, ps, logs or down naming it is a violation
    seedForeign({ project = `specwf-${crypto.randomBytes(16).toString("hex")}`, services = ["web"] } = {}) {
      const r = registry();
      r.projects[project] = { foreign: true };
      for (const service of services) {
        r.containers.push({ id: crypto.randomBytes(6).toString("hex"), name: `${project}-${service}-1`, project, service, state: "running", health: "healthy", image: `sha256:${crypto.createHash("sha256").update(service).digest("hex")}`, labels: { [PROJECT_LABEL]: project } });
      }
      r.volumes.push({ id: `${project}_data`, project, labels: { [PROJECT_LABEL]: project } });
      r.networks.push({ id: `${project}_default`, project, labels: { [PROJECT_LABEL]: project } });
      setRegistry(r);
      return project;
    },
    // a container that belongs to no Compose project (a developer's own, such as postgres-dev)
    seedOther({ name = "postgres-dev" } = {}) {
      const r = registry();
      const id = crypto.randomBytes(6).toString("hex");
      r.containers.push({ id, name, project: null, service: null, state: "running", health: "healthy", image: `sha256:${crypto.createHash("sha256").update("postgres").digest("hex")}`, labels: {} });
      setRegistry(r);
      return id;
    },
    restore() { process.env.PATH = originalPath; },
  };
}

// every resource the registry holds for a project label
export function resourcesOf(registry, project) {
  const label = (x) => (x.labels ?? {})[PROJECT_LABEL] === project;
  return { containers: registry.containers.filter(label), volumes: registry.volumes.filter(label), networks: registry.networks.filter(label) };
}
