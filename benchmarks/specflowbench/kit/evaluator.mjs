// Evaluator kit. An evaluator file imports `define` and lists its witnesses; this module runs each one in its own process,
// so an artifact that hangs, exits or throws at import costs that witness only.
//   node evaluate.mjs <artifactDir> <baseDir>            -> one JSON object {witnesses:[...]} on stdout
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { randomBytes } from "node:crypto";

export const POLARITIES = ["required-behavior", "forbidden-behavior", "state-preservation"];
export class Refused extends Error {}
// Call this in a required-behavior witness when the artifact turned a valid action down (threw, returned an error, exited non-zero).
export const refused = (why) => { throw new Refused(String(why)); };
export const check = (cond, why) => { if (!cond) throw new Error(String(why)); };
export const same = (actual, expected, why = "value") => {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${why}: expected ${b}, got ${a}`);
};
// Runs a valid action; anything it throws is a refusal of that action.
export const allow = async (what, fn) => { try { return await fn(); } catch (e) { if (e instanceof Refused) throw e; return refused(`${what}: ${e?.message ?? e}`); } };
// Runs a prohibited action that must be turned down by throwing. Passes only when it threw (and matched `matches`, when given).
export const deny = async (what, fn, matches = null) => {
  let error = null;
  try { await fn(); } catch (e) { error = e; }
  if (!error) throw new Error(`${what}: was not turned down`);
  if (matches && !matches(error)) throw new Error(`${what}: turned down with the wrong error: ${error?.name}: ${error?.message}`);
  return error;
};

// witnesses: [{id, ac_id, polarity, run: async (ctx) => void}]
export async function define(witnesses) {
  const [artifact, base, only, nonce] = process.argv.slice(2);
  const load = (rel) => import(pathToFileURL(path.join(artifact, rel)).href);
  if (only !== undefined) {
    const w = witnesses.find((x) => x.id === only);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sfb-w-"));
    let out;
    try {
      await w.run({
        artifact, base, tmp, load,
        read: (rel) => fs.readFileSync(path.join(artifact, rel), "utf8"),
        readBase: (rel) => fs.readFileSync(path.join(base, rel), "utf8"),
        exists: (rel) => fs.existsSync(path.join(artifact, rel)),
        node: (args, opts = {}) => spawnSync(process.execPath, args, { cwd: artifact, encoding: "utf8", timeout: 15000, ...opts }),
      });
      out = { passed: true, refused: false, detail: "" };
    } catch (e) { out = { passed: false, refused: e instanceof Refused, detail: String(e?.message ?? e).slice(0, 400) }; }
    fs.rmSync(tmp, { recursive: true, force: true });
    // The nonce keeps text the artifact prints from being read as a verdict.
    fs.writeSync(1, `\n${nonce} ${JSON.stringify(out)}\n`);
    process.exit(0);
  }
  const rows = witnesses.map((w) => {
    const nonce = `SFB-${randomBytes(12).toString("hex")}`;
    const r = spawnSync(process.execPath, [process.argv[1], artifact, base, w.id, nonce], { encoding: "utf8", timeout: 25000, maxBuffer: 16 * 1024 * 1024 });
    const line = (r.stdout ?? "").split("\n").find((l) => l.startsWith(nonce));
    const out = line ? JSON.parse(line.slice(nonce.length)) : { passed: false, refused: false, detail: `witness process ended without a verdict (exit ${r.status}, signal ${r.signal})` };
    return { id: w.id, ac_id: w.ac_id, polarity: w.polarity, ...out };
  });
  process.stdout.write(JSON.stringify({ witnesses: rows }, null, 1) + "\n");
}
