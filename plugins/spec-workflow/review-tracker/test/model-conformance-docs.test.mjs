import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..");
const PLUGIN = path.resolve(RT, "..");
const REPO = path.resolve(PLUGIN, "..", "..");

const BASE_PLUGIN_VERSION = "0.36.1";
const BASE_TRACKER_VERSION = "1.36.1";

const stripHtmlComments = (text) => String(text).replace(/<!--[\s\S]*?-->/g, "");
const readDoc = (absPath) => stripHtmlComments(fs.readFileSync(absPath, "utf8"));
const readJson = (absPath) => JSON.parse(fs.readFileSync(absPath, "utf8"));
const sha256 = (absPath) => crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");

const NAMED_STRINGS = [
  "gen-traces.mjs",
  "run.mjs",
  "guard-integrity.conformance/KI-69",
  "conformance tested: <N> traces, <E>/1332 transitions, 0 discrepancies at <sha12>",
  "conformance not established: <cause>",
  "unavailable (no implementation verifier configured)",
  "Trace generation runs on the host with the pinned TLC.",
  "Replay runs anywhere with Node and needs no Java.",
];

const SKILL_HEADING = "### Conformance (E4, KI-69)";

function sectionUnder(text, heading) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === heading);
  if (start < 0) return null;
  const level = heading.match(/^#+/)[0].length;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => { const m = l.match(/^(#+)\s/); return m && m[1].length <= level; });
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}

const paragraphs = (text) => text.split(/\r?\n[ \t]*\r?\n/);

test("P-6.1 the spec-guard skill has a Conformance (E4, KI-69) section naming every conformance fact", () => {
  const skill = readDoc(path.join(PLUGIN, "skills", "spec-guard", "SKILL.md"));
  const section = sectionUnder(skill, SKILL_HEADING);
  assert.ok(section !== null, `spec-guard SKILL.md has a "${SKILL_HEADING}" heading`);
  for (const s of NAMED_STRINGS) assert.ok(section.includes(s), `the ${SKILL_HEADING} section contains ${JSON.stringify(s)}`);
  assert.ok(section.includes("conformance/gen-traces.mjs"), "the generator is named by its path");
  assert.ok(section.includes("conformance/run.mjs"), "the harness is named by its path");
  assert.ok(section.includes(".claude/specs/guard-integrity.conformance/KI-69/"), "the report dir is named in full");
  assert.ok(section.includes("implementation verifier"), "the section speaks of the implementation verifier line");
});

test("P-6.1 docs/how-it-works.md has one paragraph with every conformance fact", () => {
  const doc = readDoc(path.join(REPO, "docs", "how-it-works.md"));
  for (const s of NAMED_STRINGS) assert.ok(doc.includes(s), `docs/how-it-works.md contains ${JSON.stringify(s)}`);
  const paragraph = paragraphs(doc).find((p) => p.includes("gen-traces.mjs"));
  assert.ok(paragraph, "a paragraph names gen-traces.mjs");
  for (const s of NAMED_STRINGS) assert.ok(paragraph.includes(s), `the conformance paragraph contains ${JSON.stringify(s)}`);
});

const parseVersion = (v) => {
  const m = String(v).match(/^(\d+)\.(\d+)\.(\d+)$/);
  assert.ok(m, `${JSON.stringify(v)} is a major.minor.patch version`);
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
};

const assertMinorBump = (version, base, label) => {
  const v = parseVersion(version);
  const b = parseVersion(base);
  assert.equal(v.major, b.major, `${label} ${version} keeps major ${b.major}`);
  assert.ok(v.minor > b.minor, `${label} ${version} has a minor above ${b.minor}`);
};

test("P-6.3 every plugin manifest, the marketplace entry and SERVER_VERSION agree on a minor bump over the base", () => {
  const manifests = [
    path.join(PLUGIN, "plugin.json"),
    path.join(PLUGIN, ".claude-plugin", "plugin.json"),
    path.join(PLUGIN, ".codex-plugin", "plugin.json"),
    path.join(PLUGIN, ".antigravity-plugin", "plugin.json"),
  ];
  const entry = readJson(path.join(REPO, ".claude-plugin", "marketplace.json")).plugins.find((p) => p.name === "spec-workflow");
  assert.ok(entry, "the marketplace lists spec-workflow");
  const pluginVersions = [
    ...manifests.map((p) => ({ label: path.relative(REPO, p), version: readJson(p).version })),
    { label: "the marketplace entry", version: entry.version },
  ];
  for (const { label, version } of pluginVersions) {
    assertMinorBump(version, BASE_PLUGIN_VERSION, label);
    assert.equal(version, pluginVersions[0].version, `${label} agrees with ${pluginVersions[0].label}`);
  }
  const server = fs.readFileSync(path.join(RT, "server", "review-tracker.mjs"), "utf8").match(/^const SERVER_VERSION = "([^"]+)";/m)?.[1];
  assert.ok(server, "review-tracker.mjs declares SERVER_VERSION");
  assertMinorBump(server, BASE_TRACKER_VERSION, "SERVER_VERSION");
});

const PACKAGE_FILES = new Set(["package.json", "package-lock.json"]);

function packageFiles(root, { includeNodeModules = false } = {}) {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".git") continue;
        if (entry.name === "node_modules" && !includeNodeModules) continue;
        if (fs.existsSync(path.join(abs, ".git"))) continue;
        walk(abs);
      } else if (entry.isFile() && PACKAGE_FILES.has(entry.name)) {
        found.push(path.relative(root, abs).split(path.sep).join("/"));
      }
    }
  };
  walk(root);
  return found.sort();
}

const BASE_PACKAGE_FILES = {
  "plugins/spec-workflow/review-tracker/server/package-lock.json": "26b2bbfcb20bac47976982324d1d67260fb417bfc06f23eea4be6b4d6eaddcfd",
  "plugins/spec-workflow/review-tracker/server/package.json": "bc6707811546d9301475f89d05c7c8d83205925412e31948d4a570144ddcbcdf",
  "plugins/spec-workflow/review-tracker/test/package-lock.json": "a5ff527ccd376ad2b15f0aba6af2a071eb3f12e607d9b5b32495acec28cbd0ff",
  "plugins/spec-workflow/review-tracker/test/package.json": "97686e4b6b75a5edb5bb6fb4d3aa2abc447abfa1ff07c321ac54be47309b230b",
};

test("P-6.2 the package.json and package-lock.json files outside node_modules are the base's, byte for byte", () => {
  const files = packageFiles(REPO);
  assert.deepEqual(files, Object.keys(BASE_PACKAGE_FILES).sort());
  for (const rel of files) assert.equal(sha256(path.join(REPO, rel)), BASE_PACKAGE_FILES[rel], `${rel} sha256`);
});

test("P-6.4 no package.json or package-lock.json anywhere in the repo, node_modules included, mentions rattle in any case", () => {
  const files = packageFiles(REPO, { includeNodeModules: true });
  for (const rel of Object.keys(BASE_PACKAGE_FILES)) assert.ok(files.includes(rel), `the walk covers ${rel}`);
  assert.ok(
    files.some((rel) => rel.startsWith("plugins/spec-workflow/review-tracker/server/node_modules/")),
    "the walk covers the vendored manifests under review-tracker/server/node_modules",
  );
  for (const rel of files) assert.doesNotMatch(fs.readFileSync(path.join(REPO, rel), "utf8"), /rattle/i, rel);
});
