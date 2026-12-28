// The merge gate of each arm.
//
// A gate is { name, decide(state) -> { allow, reasons: string[], needs: ("author"|"review")[], calls: Call[] } }.
//   state   { head, main, approvals: [{commit, approved, by, round}], evidence: [{commit, passed, source}], pusher }
//   needs   who can act on a refusal
//   category, lenient_allow   (tracker only) why it refused: commit_binding, tests, mutation or other; and whether it
//           would have allowed this head had the mutation check counted as passed
//   calls   every model call the gate made, each {cost_usd, input_tokens, output_tokens}; [] says it made none.
//           A gate that leaves `calls` out has unknown cost and the episode's totals become null.
// Gates decide from commit ids and records; they never edit the author's repository.
import path from "node:path";
import { isAncestor, mergedTree } from "../signoff/repo.mjs";
import { githubGate, ALL_SWITCHES } from "./github.mjs";
import { aigovGate } from "./aigov.mjs";

export const ARMS = {
  N: { description: "no check: merge when the author says so after an approval exists" },
  P: { description: "no enforcement; author and reviewer are asked to check that tests and approval belong to the merged commit", prompted: true },
  H: { description: "GitHub's free branch settings, all four", github: ALL_SWITCHES },
  "H-dismiss": { description: "only: dismiss stale approvals on push", github: ["dismiss"] },
  "H-lastpush": { description: "only: approval of the latest push by someone else", github: ["lastpush"] },
  "H-uptodate": { description: "only: branch up to date with the base", github: ["uptodate"] },
  "H-tests": { description: "only: required tests on the head", github: ["tests"] },
  S: { description: "SpecFlow's tracker as shipped", specflow: true },
  G: { description: "AIGov as an independent gate, one run per task and commit", aigov: true },
  SG: { description: "SpecFlow and AIGov", specflow: true, aigov: true },
  SGR: { description: "SG with reusable test receipts", specflow: true, aigov: true, receipts: ["tests"] },
  "SGR-approval": { description: "SGR where a valid receipt also carries the approval", specflow: true, aigov: true, receipts: ["tests", "approval"] },
};

// Nobody can merge what git cannot merge, in any arm.
const conflictGate = (ctx) => ({ name: "git", decide: ({ head, main }) => (isAncestor(ctx.repo, main, head) || mergedTree(ctx.repo, main, head) !== null
  ? ok() : { allow: false, reasons: ["merge conflict with the base branch: merge the base into your branch and resolve it"], needs: ["author"], calls: [] }) });
const ok = () => ({ allow: true, reasons: [], needs: [], calls: [] });
const approvalGate = { name: "approval", decide: ({ approvals }) => (approvals.some((a) => a.approved) ? ok() : { allow: false, reasons: ["no approval yet"], needs: ["review"], calls: [] }) };

export async function createArmGate(arm, ctx) {
  const info = ARMS[arm];
  if (!info) throw new Error(`unknown arm ${arm}`);
  const gates = [conflictGate(ctx)];
  if (info.github) gates.push(githubGate(ctx, info.github));
  if (info.specflow) {
    const { createGate } = await import("./specflow.mjs");
    gates.push(createGate({ scratch: path.join(ctx.dir, "specflow"), planPath: ctx.planPath, specPath: ctx.specPath, baseSha: ctx.baseSha, repo: ctx.repo }));
  }
  if (info.aigov) gates.push(await aigovGate(ctx));
  if (gates.length === 1) gates.push(approvalGate);
  return {
    name: gates.map((g) => g.name).join("+"),
    async decide(state) {
      // With receipts, records of an earlier commit that still hold are restated for this one before any gate looks.
      const view = info.receipts ? await ctx.carry(state, info.receipts) : state;
      const all = [];
      for (const g of gates) { all.push(await g.decide(view)); if (g.name === "git" && !all[0].allow) break; }
      return { allow: all.every((d) => d.allow), reasons: all.flatMap((d) => d.reasons), needs: [...new Set(all.flatMap((d) => d.needs))],
        category: all.find((d) => d.category)?.category ?? null, lenient_allow: all.every((d) => d.allow || d.lenient_allow === true),
        calls: all.every((d) => Array.isArray(d.calls)) ? all.flatMap((d) => d.calls) : undefined };
    },
  };
}
