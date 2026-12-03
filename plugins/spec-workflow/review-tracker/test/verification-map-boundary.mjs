#!/usr/bin/env node
// Build-time boundary check (S03, P-10.1): the 14 files S03 must not change still have the bytes they had at 510b1c9.
//
//   node test/verification-map-boundary.mjs [<repo root>]
//
// Prints `boundary: <n> of 14 unchanged` and, per file whose sha256 differs (or that is missing), `changed: <path>`.
// Exits 0 only when all 14 match. It needs no git (the recipe container's /app has none) and is not a .test.mjs, so the
// suite never runs it after other sessions integrate their own changes to these files.
// The expected hashes are `git show 510b1c9:<path> | shasum -a 256`, computed 2026-11-30.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const BOUNDARY = [
  ["plugins/spec-workflow/review-tracker/server/impl.mjs", "5719b86170d7078f1d301b0491f3197187837f66ada96796d371861f8b975cf0"],
  ["plugins/spec-workflow/review-tracker/server/review-tracker.mjs", "9a1fe3b95a2e5a1d2df75d5778f84dafb6553c148f29c88717bed161042a5dd6"],
  ["plugins/spec-workflow/review-tracker/server/environment.mjs", "75f44994d65da56d2046413d09c8ea7e2fd03b275827c49afcc6630b198532c1"],
  ["plugins/spec-workflow/review-tracker/server/orbstack.mjs", "76bb338fbedb2a42563318ca000faa89ef3956cf563d5c0b2bcb68cc793e7ac9"],
  ["plugins/spec-workflow/review-tracker/server/env-preflight.mjs", "0ee28036c67873c227a23d8906c969b8f8c9fc772b889285a4d1a6b609e8d2f7"],
  ["plugins/spec-workflow/review-tracker/test/run-all.sh", "8606c359067d313573fb59627a20c4dfcdf9a2a3e64404a3bc4476ced42a1a5d"],
  ["plugins/spec-workflow/review-tracker/test/node-tests.sh", "4d0dd5fe7e3db147b4c3d1ab445dc818995553547fc374278086279d8c3b5a07"],
  ["plugins/spec-workflow/review-tracker/test/skill-text.test.mjs", "faac39f690e8fb72484129c26ea3d9c4c227ed0c20f389aefd5d3413f6fa0d13"],
  ["plugins/spec-workflow/review-tracker/test/helpers/realign.mjs", "67862ebc615dcfbc5747148427ed80f77becf2079bec288bb78b495717bffab4"],
  ["plugins/spec-workflow/review-tracker/test/fixtures/fake-docker/docker", "3af2b009ba8e49b0491991b13dacbcca10356d617a4543bbbd3e5d67b54e54cb"],
  ["docs/development.md", "6e8616943ddc0a771c9aaf5c60e4b0043e90a255277263bfd61d41014651a6f3"],
  ["docs/how-it-works.md", "5f23210546d88f20e30ddd1f6130db70055a578da92c7a8da376e73dfd82395b"],
  ["plugins/spec-workflow/.claude-plugin/plugin.json", "5176cbe1e3e4491c24712a4ae97bfd184e1ef61c4bbb2752f73eff582fe4257b"],
  [".claude-plugin/marketplace.json", "491db7b18d530fca3ba458ced929fe4e025d7ef91a1b7adb493ebef7819e8c90"],
];

// -> {unchanged, changed: [path]}; a file that cannot be read is changed
export function checkBoundary(root) {
  const changed = [];
  for (const [rel, expected] of BOUNDARY) {
    let actual = null;
    try { actual = crypto.createHash("sha256").update(fs.readFileSync(path.join(root, rel))).digest("hex"); } catch { /* missing: changed */ }
    if (actual !== expected) changed.push(rel);
  }
  return { unchanged: BOUNDARY.length - changed.length, changed };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../.."));
  const { unchanged, changed } = checkBoundary(root);
  console.log(`boundary: ${unchanged} of ${BOUNDARY.length} unchanged`);
  for (const rel of changed) console.log(`changed: ${rel}`);
  process.exit(changed.length ? 1 : 0);
}
