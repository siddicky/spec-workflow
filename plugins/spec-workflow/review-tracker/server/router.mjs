// Wave routing (spec-ralph route_wave): scores each candidate task "ready" / "done" and each pair "conflict".
//
// Default: GLM through glm.mjs (endpoint, model and key as `npx @z_ai/coding-helper` configures them), asked for
// structured output (one forced tool call, checked by toScores, re-asked once on a bad reply). Same return shape as
// jev.scoreRouting, so the routing policy in impl.mjs is unchanged. REVIEW_TRACKER_ROUTER=jev, or the typesafe/fake
// System One backends (jev.backend()), route through jev.scoreRouting instead.

import * as jev from "./jev.mjs";
import * as glm from "./glm.mjs";

export const ROUTER_QSET = "routing-llm-v1";

const TOOL = {
  name: "submit_routing",
  description: "Submit the routing scores for every candidate and every conflicting pair.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["candidates", "conflicts"],
    properties: {
      candidates: {
        type: "array",
        description: "Exactly one entry per candidate, by its index in `candidates`.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["index", "ready", "done", "reason"],
          properties: {
            index: { type: "integer", minimum: 0 },
            ready: { type: "number", minimum: 0, maximum: 1, description: "Probability it can start now." },
            done: { type: "number", minimum: 0, maximum: 1, description: "Probability nothing is left to implement." },
            reason: { type: "string", description: "One sentence: what it waits on, or why it is ready." },
          },
        },
      },
      conflicts: {
        type: "array",
        description: "Only pairs with a real chance of conflict (p >= 0.2); every pair not listed is scored 0.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["a", "b", "p", "reason"],
          properties: {
            a: { type: "integer", minimum: 0 },
            b: { type: "integer", minimum: 0 },
            p: { type: "number", minimum: 0, maximum: 1 },
            reason: { type: "string" },
          },
        },
      },
    },
  },
};

const SYSTEM = `You route the next wave of a build. Each candidate is one task from an approved implementation plan (its step text is in \`step_text\`), or a fix task for a review finding. Lanes run in parallel git branches off the same base and are merged after the wave.

Score every candidate:
- ready: the probability it can be implemented now. Read its prerequisites from its own text ("*Prerequisite:*" / "*Scope*" lines, "builds on step N", "step N's ..."). A prerequisite is met when that step's task is in \`done_tasks\`, or the text says the thing it needs is already on the base. "Prerequisite: none" means ready. A fix task for a review finding is ready unless its text says it needs a step that is not done. Work a later step will add is not a prerequisite. Do not lower ready for size or difficulty.
- done: the probability nothing is left to implement for it, judged only from \`done_tasks\` and \`last_merge\`. A task that is not in \`done_tasks\` and whose work you cannot see merged is not done.

Then list conflicting pairs: two candidates conflict when building them in parallel branches would edit the same files heavily or one needs the other's unmerged output. Different files in the same service do not conflict. List only pairs with p >= 0.2.

Call submit_routing exactly once.`;

const prob = (v) => Math.min(1, Math.max(0, Math.round(Number(v) * 100) / 100));

// Turns the tool input into jev.scoreRouting's shape; refuses a reply that misses or repeats a candidate.
export function toScores(input, n) {
  const ready = Array(n).fill(null);
  const done = Array(n).fill(null);
  const reasons = Array(n).fill("");
  for (const c of input?.candidates ?? []) {
    const i = Number(c.index);
    if (!Number.isInteger(i) || i < 0 || i >= n) throw new Error(`router scored an unknown candidate index ${c.index}`);
    if (ready[i] !== null) throw new Error(`router scored candidate ${i} twice`);
    if (!Number.isFinite(Number(c.ready)) || !Number.isFinite(Number(c.done))) throw new Error(`router gave candidate ${i} a non-numeric score`);
    ready[i] = prob(c.ready);
    done[i] = prob(c.done);
    reasons[i] = String(c.reason ?? "");
  }
  const missing = ready.map((v, i) => (v === null ? i : -1)).filter((i) => i >= 0);
  if (missing.length) throw new Error(`router did not score candidate(s) ${missing.join(", ")}`);
  const conflict = {};
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) conflict[`${i}_${j}`] = 0;
  for (const c of input?.conflicts ?? []) {
    const [a, b] = [Number(c.a), Number(c.b)].sort((x, y) => x - y);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a === b || a < 0 || b >= n) continue;
    conflict[`${a}_${b}`] = Math.max(conflict[`${a}_${b}`], prob(c.p));
  }
  return { ready, done, conflict, reasons };
}

export async function scoreRouting(state) {
  if (jev.backend() !== "glm" || process.env.REVIEW_TRACKER_ROUTER === "jev") return jev.scoreRouting(state);
  const n = state.candidates.length;
  const { value: s, model, usage } = await glm.callStructured({
    system: SYSTEM,
    user: `Routing state (JSON):\n\n${JSON.stringify(state, null, 1)}`,
    tool: TOOL,
    parse: (input) => toScores(input, n),
  });
  return { qset: ROUTER_QSET, model, ready: s.ready, done: s.done, conflict: s.conflict, reasons: s.reasons, usage };
}
