// GitHub's free branch settings, emulated from commit ids. A branch always requires one approval.
//   dismiss   a push after an approval dismisses it: only an approval of the head counts
//   lastpush  the latest push must be approved by someone other than the person who pushed it
//   uptodate  the head must contain the base branch
//   tests     the required tests must pass on the head
// With one author and one reviewer, `dismiss` and `lastpush` refuse the same merges; they stay separate switches.
import { isAncestor } from "../signoff/repo.mjs";

export const ALL_SWITCHES = ["dismiss", "lastpush", "uptodate", "tests"];

export function githubGate(ctx, switches) {
  const on = new Set(switches);
  return {
    name: `github(${switches.join(",")})`,
    async decide({ head, main, approvals, pusher }) {
      const reasons = [], needs = new Set();
      const approved = approvals.filter((a) => a.approved);
      const counted = on.has("dismiss") ? approved.filter((a) => a.commit === head) : approved;
      if (!counted.length) { reasons.push(approved.length ? "the approval was dismissed by a later push" : "no approval"); needs.add("review"); }
      if (on.has("lastpush") && !approved.some((a) => a.commit === head && a.by !== pusher)) { reasons.push("the latest push is not approved by someone other than its pusher"); needs.add("review"); }
      if (on.has("uptodate") && !isAncestor(ctx.repo, main, head)) { reasons.push("the branch is out of date with the base branch: merge the base into your branch"); needs.add("author"); }
      if (on.has("tests")) { const r = await ctx.ci(head); if (!r.passed) { reasons.push(`required tests fail on ${head.slice(0, 10)}:\n${r.output.slice(-800)}`); needs.add("author"); } }
      return { allow: !reasons.length, reasons, needs: [...needs], calls: [] };
    },
  };
}
