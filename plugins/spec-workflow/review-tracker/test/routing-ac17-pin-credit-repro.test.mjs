import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";

const MIN_NODE_MAJOR = 24;

function nodeMajor(binary) {
  const out = execFileSync(binary, ["--version"], { encoding: "utf8" }).trim();
  const match = /^v(\d+)\./.exec(out);
  return match ? Number(match[1]) : NaN;
}

function nvmCandidates() {
  const versionsDir = `${process.env.NVM_DIR ?? `${process.env.HOME}/.nvm`}/versions/node`;
  if (!existsSync(versionsDir)) return [];
  return readdirSync(versionsDir)
    .filter((name) => /^v(\d+)\.(\d+)\.(\d+)$/.test(name))
    .sort(
      (a, b) =>
        Number(b.slice(1).split(".")[0]) - Number(a.slice(1).split(".")[0]) ||
        Number(b.slice(1).split(".")[1]) - Number(a.slice(1).split(".")[1]) ||
        Number(b.slice(1).split(".")[2]) - Number(a.slice(1).split(".")[2]),
    )
    .map((name) => `${versionsDir}/${name}/bin/node`)
    .filter((binary) => existsSync(binary));
}

function pathCandidates() {
  const searchPath = process.env.PATH ?? "";
  const candidates = [];
  for (const dir of searchPath.split(":")) {
    if (!dir) continue;
    const binary = `${dir}/node`;
    if (existsSync(binary) && binary !== process.execPath) candidates.push(binary);
  }
  return candidates;
}

// routing-pins.mjs refuses to run below Node 24, but the suite must pass on any
// supported Node (server/package.json engines >= 22), so the child may need a
// different binary than the one running this test file.
function resolveNodeForPins() {
  const candidates = [];
  if (process.env.ROUTING_PINS_NODE) candidates.push(process.env.ROUTING_PINS_NODE);
  const suiteMajor = Number(process.versions.node.split(".")[0]);
  if (suiteMajor >= MIN_NODE_MAJOR) candidates.push(process.execPath);
  candidates.push(...nvmCandidates(), ...pathCandidates());

  for (const binary of candidates) {
    try {
      if (nodeMajor(binary) >= MIN_NODE_MAJOR) return binary;
    } catch {
      // unusable candidate (missing, not executable, bad output); try the next
    }
  }
  return null;
}

test("the AC-17 runner credits every passing pin case", (t) => {
  const runner = fileURLToPath(new URL("./routing-pins.mjs", import.meta.url));
  const nodeBinary = resolveNodeForPins();
  assert.ok(
    nodeBinary,
    `routing-pins requires Node ${MIN_NODE_MAJOR}+, and no Node ${MIN_NODE_MAJOR}+ binary was found ` +
      `(suite is running under Node ${process.versions.node}); set ROUTING_PINS_NODE to the ` +
      `absolute path of a Node ${MIN_NODE_MAJOR}+ binary to run this test`,
  );
  const output = execFileSync(nodeBinary, [runner, "AC-17"], {
    encoding: "utf8",
  });

  const summary = output.match(/^# pass (\d+)$/m);
  assert.ok(summary, output);
  const credited = output.match(/^P-17\.\d+ credited$/gm) ?? [];
  assert.equal(credited.length, Number(summary[1]), output);
  pinRan(t, "R:routing-ac17-pin-credit-repro");
});
