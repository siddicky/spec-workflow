import fs from "node:fs";
import path from "node:path";
import { createReplayGuard } from "./replay-guard.mjs";

export { CHECKER_JAR } from "./replay-guard.mjs";

const FIRST_BULLET = "Spend(amount) == /\\ CheckFunds";
const WITH_AN_END = "Spend(amount) == /\\ left >= 0\n                 /\\ CheckFunds";

/**
 * The guard of `createReplayGuard`, in the same form, whose `Spend` stops below zero. So its model has an end also under
 * `Broken.cfg` when its rule is taken out.
 */
export function createMutationGuard(dir) {
  const guard = createReplayGuard(dir);
  const file = path.join(guard.modelDir, "Budget.tla");
  const model = fs.readFileSync(file, "utf8");
  if (!model.includes(FIRST_BULLET)) throw new Error("the small guard's Spend does not begin as expected");
  fs.writeFileSync(file, model.replace(FIRST_BULLET, () => WITH_AN_END));
  guard.repo.git("add", "-f", ".claude");
  guard.repo.git("commit", "-qm", "Give the model an end");
  return guard;
}
