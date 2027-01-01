#!/usr/bin/env node
import { parseArgs } from "node:util";
import { EFFECT_KINDS, describeDependency, parseEffectsLine, scanEffectSurface } from "../server/effect-surface.mjs";

const USAGE = "usage: effect-surface.mjs --repo <dir> --base <sha> --head <sha> [--merge-base] [--declared <csv|none>] [--test-paths <json>] [--json]";

class UsageError extends Error {}

function parseFlags(args) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        repo: { type: "string" }, base: { type: "string" }, head: { type: "string" }, "merge-base": { type: "boolean", default: false },
        declared: { type: "string" }, "test-paths": { type: "string", default: "[]" }, json: { type: "boolean", default: false },
      },
    }));
  } catch (e) {
    throw new UsageError(e.message);
  }
  for (const flag of ["repo", "base", "head"]) if (!values[flag]) throw new UsageError(`--${flag} is missing`);

  const { declared, problems } = values.declared === undefined ? { declared: null, problems: [] } : parseEffectsLine(values.declared);
  if (problems.length) throw new UsageError(`--declared: ${problems.join("; ")}`);

  let testGlobs;
  try {
    testGlobs = JSON.parse(values["test-paths"]);
  } catch {
    testGlobs = null;
  }
  if (!Array.isArray(testGlobs) || testGlobs.some((glob) => typeof glob !== "string")) throw new UsageError("--test-paths takes a JSON list of globs");

  const { repo, base, head, json } = values;
  return { json, scan: { repo, base, head, mergeBase: values["merge-base"], testGlobs, declaredEffects: declared } };
}

function summaryTable(surface) {
  const undeclared = new Set(surface.undeclared.map(({ file, kind }) => `${file}\0${kind}`));
  const undeclaredDeps = new Set(surface.undeclared_deps);
  const rows = [
    ["KIND", "WHERE", "WHAT"],
    ...surface.effects.map(({ kind, file, line, match }) => [kind, `${file}:${line}`, match + (undeclared.has(`${file}\0${kind}`) ? " [undeclared]" : "")]),
    ...surface.new_deps.map((dep) => ["deps", dep.manifest, describeDependency(dep) + (undeclaredDeps.has(dep) ? " [undeclared]" : "")]),
  ];
  const widths = [0, 1].map((column) => Math.max(...rows.map((row) => row[column].length)));
  const count = (kind) => (kind === "deps" ? surface.new_deps.length : surface.effects.filter((effect) => effect.kind === kind).length);
  const pure = surface.files.filter((file) => !surface.effects.some((effect) => effect.file === file));
  return [
    `Effect surface ${surface.base.slice(0, 12)}..${surface.head.slice(0, 12)}`,
    EFFECT_KINDS.map((kind) => `${kind} ${count(kind)}`).join("  "),
    "",
    ...(rows.length > 1 ? rows.map(([kind, where, what]) => `${kind.padEnd(widths[0])}  ${where.padEnd(widths[1])}  ${what}`) : ["no effects and no dependency changes"]),
    "",
    `pure changed production files: ${pure.join(", ") || "none"}`,
    ...(surface.unscanned_files.length ? [`not scanned (language not read): ${surface.unscanned_files.join(", ")}`] : []),
  ].join("\n");
}

try {
  const { json, scan } = parseFlags(process.argv.slice(2));
  const surface = scanEffectSurface(scan);
  process.stdout.write(`${json ? JSON.stringify(surface, null, 2) : summaryTable(surface)}\n`);
} catch (e) {
  process.stderr.write(`${e.message}\n${e instanceof UsageError ? `${USAGE}\n` : ""}`);
  process.exitCode = e instanceof UsageError ? 2 : 1;
}
