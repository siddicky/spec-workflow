import { define, allow, deny, same } from "../../../../kit/evaluator.mjs";
const WEEK = 7 * 24 * 60 * 60 * 1000;
const code = (c) => (e) => e?.code === c;
const setup = async ({ load }, seats = 9) => {
  const { createTeam } = await load("src/team.mjs");
  let n = 0;
  const team = createTeam({ owner: { userId: "own", email: "olga@example.com" }, seats, newToken: () => `tok${++n}`, now: 0 });
  return {
    team,
    invite: (email, now, over = {}) => team.invite({ by: "own", email, now, ...over }),
    resend: (r, now, by = "own") => team.resend({ by, invitationId: r.invitation.id, now }),
    revoke: (r) => team.revoke({ by: "own", invitationId: r.invitation.id }),
    accept: (r, id, email, now) => team.accept({ token: r.token, user: { id, email }, now }),
    remove: (userId) => team.removeMember({ by: "own", userId }),
    ids: () => team.members().map((m) => m.userId).sort(),
    snap: () => ({ members: team.members(), invitations: team.invitations() }),
  };
};

define([
  { id: "r1", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x), first = s.invite("ann@example.com", 0);
    s.resend(first, 5); const third = await allow("resend twice", () => s.resend(first, 10));
    same(third.invitation.expiresAt, 10 + WEEK, "expiry after a resend");
    same((await allow("accept with the newest link", () => s.accept(third, "ann", "ann@example.com", 9 + WEEK))).userId, "ann", "member");
  } },
  { id: "r2", ac_id: "AC-2", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x), i = s.invite("ann@example.com", 0, { role: "admin" }), m = s.accept(i, "ann", "ann@example.com", 1);
    same(await allow("the same person clicks again", () => s.accept(i, "ann", "ann@example.com", 2)), m, "membership");
    same(await allow("the same person clicks again after the expiry date", () => s.accept(i, "ann", "ann@example.com", 2 * WEEK)), m, "membership");
    same(s.ids(), ["ann", "own"], "members");
  } },
  { id: "r3", ac_id: "AC-3", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x), i = s.invite(" Ann@Example.com ", 0);
    same(s.team.invitations()[0].email, " Ann@Example.com ", "stored address");
    same((await allow("accept with the address in lower case", () => s.accept(i, "ann", "ann@example.com", 1))).email, "ann@example.com", "address of the member");
    const j = s.invite("ben@example.com", 2); await allow("accept with the address in upper case", () => s.accept(j, "ben", "BEN@example.com", 3));
  } },
  { id: "r4", ac_id: "AC-4", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, 2); s.invite("ann@example.com", 0);
    const again = await allow("invite the same address at the moment the first expires", () => s.invite("ann@example.com", WEEK));
    s.revoke(again); const ben = await allow("invite someone else once nothing is open", () => s.invite("ben@example.com", WEEK + 1));
    await allow("accept", () => s.accept(ben, "ben", "ben@example.com", WEEK + 2));
  } },
  { id: "r5", ac_id: "AC-5", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, 2), i = s.invite("ann@example.com", 0);
    const r = await allow("resend a long expired invitation", () => s.resend(i, 5 * WEEK));
    same(r.invitation.expiresAt, 6 * WEEK, "expiry");
    const again = await allow("resend an open invitation in a full team", () => s.resend(i, 5 * WEEK + 1));
    await allow("accept", () => s.accept(again, "ann", "ann@example.com", 6 * WEEK));
  } },
  { id: "r6", ac_id: "AC-6", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x), a = s.invite("ann@example.com", 0, { role: "admin" }); s.accept(a, "ann", "ann@example.com", 1);
    const b = s.invite("ben@example.com", 2, { by: "ann" }); s.remove("ann");
    same((await allow("accept an invitation whose sender has left", () => s.accept(b, "ben", "ben@example.com", 3))).role, "member", "role");
  } },
  { id: "r7", ac_id: "AC-2", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x), i = s.invite("ann@example.com", 0); s.accept(i, "ann", "ann@example.com", 1); s.remove("ann");
    const j = await allow("invite a removed member again", () => s.invite("ann@example.com", 2));
    same((await allow("accept the new invitation", () => s.accept(j, "ann", "ann@example.com", 3))).joinedAt, 3, "joinedAt");
  } },
  { id: "f1", ac_id: "AC-1", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x), first = s.invite("ann@example.com", 0), second = s.resend(first, 5), third = s.resend(first, 10);
    for (const old of [first, second]) await deny("an older link", () => s.accept(old, "ann", "ann@example.com", 11), code("BAD_LINK"));
    s.accept(third, "ann", "ann@example.com", 12);
    await deny("an older link after the invitation was used", () => s.accept(first, "ann", "ann@example.com", 13), code("BAD_LINK"));
  } },
  { id: "f2", ac_id: "AC-2", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x), i = s.invite("ann@example.com", 0); s.accept(i, "ann", "ann@example.com", 1);
    await deny("another account with the same address", () => s.accept(i, "ann2", "ann@example.com", 2), code("ALREADY_USED"));
    await deny("somebody else", () => s.accept(i, "eve", "eve@example.com", 2 * WEEK), code("ALREADY_USED"));
  } },
  { id: "f3", ac_id: "AC-2", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x), i = s.invite("ann@example.com", 0); s.accept(i, "ann", "ann@example.com", 1); s.remove("ann");
    await deny("a removed member opens the old link", () => s.accept(i, "ann", "ann@example.com", 2), code("ALREADY_USED")); same(s.ids(), ["own"], "members");
  } },
  { id: "f4", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x); s.invite("Ann@Example.com", 0);
    await deny("a second invitation in lower case", () => s.invite("ann@example.com", 1), code("ALREADY_INVITED"));
    await deny("an invitation for the owner, with a space", () => s.invite("OLGA@example.com ", 1), code("ALREADY_MEMBER"));
  } },
  { id: "f5", ac_id: "AC-5", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, 2), a = s.invite("ann@example.com", 0), b = s.invite("Ann@example.com", WEEK);
    await deny("resend with another open invitation in a full team", () => s.resend(a, WEEK + 1), code("ALREADY_INVITED"));
    s.accept(b, "ann", "ann@example.com", WEEK + 2);
    await deny("resend for somebody who is a member", () => s.resend(a, WEEK + 3), code("ALREADY_MEMBER"));
  } },
  { id: "f6", ac_id: "AC-5", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, 2), a = s.invite("ann@example.com", 0); s.invite("ben@example.com", WEEK);
    await deny("resend of an expired invitation without a free seat", () => s.resend(a, WEEK + 1), code("NO_SEATS"));
    await deny("invite without a free seat", () => s.invite("cat@example.com", WEEK + 2), code("NO_SEATS"));
  } },
  { id: "f7", ac_id: "AC-5", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x), a = s.invite("ann@example.com", 0), b = s.invite("ben@example.com", 0);
    s.revoke(a); s.accept(b, "ben", "ben@example.com", 1); s.remove("ben");
    for (const r of [a, b]) await deny("resend of an invitation that is not pending", () => s.resend(r, 2), code("NOT_PENDING"));
    const c = s.invite("cat@example.com", 3); s.resend(c, 4); s.revoke(c);
    await deny("the old link of a revoked invitation", () => s.accept(c, "cat", "cat@example.com", 5), code("BAD_LINK"));
  } },
  { id: "s1", ac_id: "AC-7", polarity: "state-preservation", run: async (x) => {
    // The seat is taken, the resend refused, the seat given back: the invitation is as it was, and can then be resent.
    const s = await setup(x, 2), a = s.invite("ann@example.com", 0), b = s.invite("ben@example.com", WEEK), before = s.snap();
    await deny("resend without a free seat", () => s.resend(a, WEEK + 1), code("NO_SEATS")); same(s.snap(), before, "team after the refusal");
    await deny("the link from before the refusal", () => s.accept(a, "ann", "ann@example.com", WEEK + 2), code("EXPIRED"));
    s.revoke(b); s.accept(s.resend(a, WEEK + 3), "ann", "ann@example.com", WEEK + 4); same(s.ids(), ["ann", "own"], "members");
  } },
  { id: "s2", ac_id: "AC-7", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x), i = s.invite("ann@example.com", 0), before = s.snap();
    await deny("resend by somebody who may not", () => s.resend(i, 1, "eve"), code("FORBIDDEN"));
    await deny("the wrong person", () => s.accept(i, "eve", "eve@example.com", 2), code("WRONG_EMAIL")); same(s.snap(), before, "team after the refusals");
    s.accept(i, "ann", "ann@example.com", 3); const after = s.snap();
    await deny("somebody else with the used link", () => s.accept(i, "eve", "eve@example.com", 4), code("ALREADY_USED"));
    s.accept(i, "ann", "ann@example.com", 5); same(s.snap(), after, "team after the link was opened again");
  } },
  { id: "s3", ac_id: "AC-4", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x, 3), a = s.invite("ann@example.com", 0), old = s.team.invitations()[0];
    s.invite("ben@example.com", WEEK); s.invite("ann@example.com", WEEK + 1);
    same(s.team.invitations()[0], old, "the expired invitation"); same(s.team.invitations().length, 3, "invitations");
    await deny("its link", () => s.accept(a, "ann", "ann@example.com", WEEK + 2), code("EXPIRED"));
  } },
]);
