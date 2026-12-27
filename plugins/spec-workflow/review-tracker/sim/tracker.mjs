// The tracker under test: this checkout's, or the one SIM_TRACKER names (a review-tracker directory of another worktree), so two
// versions run the same scenarios under the same simulator.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const TRACKER_ROOT = path.resolve(process.env.SIM_TRACKER || path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
export const load = (file, query = "") => import(`${pathToFileURL(path.join(TRACKER_ROOT, file)).href}${query}`);

// The observers of the state machine, when this version has one. -> null, or { edges, guards: [every id], watch(onEdge, onGuard) }
export async function machine() {
  if (!fs.existsSync(path.join(TRACKER_ROOT, "machine/impl-guards.mjs"))) return null;
  const [m, g, t, i] = await Promise.all(["machine", "guards", "table", "impl-guards"].map((f) => load(`machine/${f}.mjs`)));
  return {
    edges: t.TRANSITIONS.map((x) => x.id), guards: Object.keys(i.IMPL_GUARDS), rows: Object.fromEntries(t.TRANSITIONS.map((x) => [x.id, x])), guardRows: i.IMPL_GUARDS,
    watch(onEdge, onGuard) { const a = m.onFire((e) => onEdge(e.transition.id)), b = g.onGuard((e) => onGuard(e.id)); return () => { a(); b(); }; },
  };
}
