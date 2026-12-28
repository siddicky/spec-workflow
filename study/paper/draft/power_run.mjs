// Re-runs the preregistered power simulation and writes data/power.json.
import fs from "node:fs";
import { power, scenariosFor } from "../../../benchmarks/specflowbench/bin/signoff-power.mjs";
const out = { sims: 2000, needed: [], planned: {} };
for (const rho of [0.05, 0.2, 0.4]) for (const repeats of [1, 3, 5])
  out.needed.push({ rho, repeats, a05: scenariosFor({ repeats, rho, alpha: "0.05" }), a0125: scenariosFor({ repeats, rho, alpha: "0.0125" }) });
out.planned = { scenarios: 80, repeats: 3, rho: 0.2, alpha: 0.0125, power: power({ scenarios: 80, repeats: 3, rho: 0.2, alpha: "0.0125" }) };
fs.writeFileSync(new URL("data/power.json", import.meta.url), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out.planned));
