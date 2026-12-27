// node ki2-real-judge.mjs <log> ...: judges logs printed by `node ki2-real-trial.mjs <tree> into|out` against the committed KI-2 model, with and without Gate in the view
import fs from "node:fs"; import path from "node:path";
import { judge } from "./trace.mjs";
const model = path.join(import.meta.dirname, "../monotonic-gate-convergence.guards/KI-2");
const rd = (f) => JSON.parse(fs.readFileSync(f, "utf8").split("\n").find((l) => l.startsWith("LOG")).slice(3)).map(({ why, ...l }) => l);
const names = process.argv.slice(2), view = ["findings", "reports", "seq", "cycle", "gated", "Gate"];
for (const v of [view, view.slice(0, 5)]) {
  const r = judge(model, names.map((n) => rd(n).map((l) => ({ ...l, state: Object.fromEntries(v.map((k) => [k, l.state[k]])) }))), v);
  console.log(v.includes("Gate") ? "with Gate   " : "without Gate", names.map((n, i) => `${path.basename(n)} ${JSON.stringify(r.runs[i])}`).join("  "));
}
