// Reusable test receipts: evidence for commit A counts at commit B only if every file the test read is unchanged.
//
// Interface (the whole contract a real tool has to meet):
//   createReceipts({ scratch }) -> {
//     name,
//     record({ repo, commit, commands }) -> receipt { commit, passed, output }   runs the tests and keeps what they read
//     holds(receipt, { repo, commit }) -> { valid, reason }                       never runs a test
//   }
// The tool is study/receipts, through receipts-cli.mjs. SIGNOFF_RECEIPTS names another module exporting createReceipts
// (for development); `register` and `run` refuse it.
import { pathToFileURL, fileURLToPath } from "node:url";

export async function loadReceipts(opts) {
  const which = process.env.SIGNOFF_RECEIPTS;
  const mod = await import(!which || which === "cli" ? "./receipts-cli.mjs" : pathToFileURL(which).href);
  return mod.createReceipts(opts);
}
