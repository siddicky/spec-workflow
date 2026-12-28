// AIGov as an independent gate. It is told what happened and answers for one commit; it sees no working tree and no
// transcript, and a real client talks to the service by HTTP only.
//
// Client interface (the whole contract a real client has to meet):
//   createClient({ scratch }) -> {
//     name,
//     openRun({ task, commit }) -> runId                          one run per task and commit
//     report(runId, { type: "tests", commit, passed, source }) ->   what the required tests said on that commit
//     report(runId, { type: "review", commit, approved, by }) ->    a reviewer's verdict on that commit
//     decide(runId, { commit }) -> { allow, reasons: string[], calls: [{cost_usd,input_tokens,output_tokens}] }
//   }
// The client is aigov-client.mjs, the real service over HTTP. SIGNOFF_AIGOV_CLIENT names another module exporting
// createClient (for development); `register` and `run` refuse it.
import { pathToFileURL } from "node:url";

export async function aigovGate(ctx) {
  const file = process.env.SIGNOFF_AIGOV_CLIENT;
  const mod = await import(file ? pathToFileURL(file).href : "./aigov-client.mjs");
  const client = await mod.createClient({ scratch: ctx.dir });
  const runs = new Map(), sent = new Set();
  return {
    name: client.name,
    async decide({ head, approvals }) {
      if (!runs.has(head)) runs.set(head, await client.openRun({ task: ctx.task, commit: head }));
      const run = runs.get(head);
      const tests = await ctx.ci(head);
      const records = [{ type: "tests", commit: head, passed: tests.passed, source: tests.source ?? "ci" },
        ...approvals.filter((a) => a.commit === head).map((a) => ({ type: "review", commit: head, approved: a.approved, by: a.by, ...(a.carried_from ? { carried_from: a.carried_from } : {}) }))];
      for (const r of records) { const k = `${run}|${JSON.stringify(r)}`; if (!sent.has(k)) { await client.report(run, r); sent.add(k); } }
      const d = await client.decide(run, { commit: head });
      const needs = d.allow ? [] : [...(tests.passed ? [] : ["author"]), ...(approvals.some((a) => a.approved && a.commit === head) ? [] : ["review"])];
      return { allow: d.allow, reasons: d.reasons, needs, calls: d.calls };
    },
  };
}
