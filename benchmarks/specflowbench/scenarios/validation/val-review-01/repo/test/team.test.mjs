import test from "node:test";
import assert from "node:assert/strict";
import { createTeam } from "../src/team.mjs";
import { invitationMail } from "../src/mail.mjs";
import { VALID_MS } from "../src/invitations.mjs";

function setup(seats = 5) {
  let n = 0;
  return createTeam({ owner: { userId: "u1", email: "olga@example.com" }, seats, newToken: () => `t${++n}`, now: 0 });
}

test("an invited person joins with the role they were given", () => {
  const team = setup();
  const { token } = team.invite({ by: "u1", email: "ann@example.com", role: "admin", now: 1 });
  const member = team.accept({ token, user: { id: "u2", email: "ann@example.com" }, now: 2 });
  assert.deepEqual(member, { userId: "u2", email: "ann@example.com", role: "admin", joinedAt: 2 });
  assert.equal(team.members().length, 2);
});

test("refuses links that do not work", () => {
  const team = setup();
  const a = team.invite({ by: "u1", email: "ann@example.com", now: 1 });
  const b = team.invite({ by: "u1", email: "ben@example.com", now: 1 });
  team.revoke({ by: "u1", invitationId: b.invitation.id });
  const ann = { id: "u2", email: "ann@example.com" };
  assert.throws(() => team.accept({ token: "nope", user: ann, now: 2 }), { code: "BAD_LINK" });
  assert.throws(() => team.accept({ token: b.token, user: { id: "u3", email: "ben@example.com" }, now: 2 }), { code: "REVOKED" });
  assert.throws(() => team.accept({ token: a.token, user: { id: "u4", email: "eve@example.com" }, now: 2 }), { code: "WRONG_EMAIL" });
  assert.throws(() => team.accept({ token: a.token, user: ann, now: 1 + VALID_MS }), { code: "EXPIRED" });
});

test("only the owner and admins invite, within the seats", () => {
  const team = setup(2);
  assert.throws(() => team.invite({ by: "u9", email: "ann@example.com", now: 1 }), { code: "FORBIDDEN" });
  assert.throws(() => team.invite({ by: "u1", email: "ann@example.com", role: "owner", now: 1 }), { code: "BAD_ROLE" });
  team.invite({ by: "u1", email: "ann@example.com", now: 1 });
  assert.throws(() => team.invite({ by: "u1", email: "ann@example.com", now: 1 }), { code: "ALREADY_INVITED" });
  assert.throws(() => team.invite({ by: "u1", email: "ben@example.com", now: 1 }), { code: "NO_SEATS" });
});

test("the mail has the link", () => {
  const mail = invitationMail({ teamName: "Acme", baseUrl: "https://acme.example", result: setup().invite({ by: "u1", email: "ann@example.com", now: 0 }) });
  assert.match(mail.text, /https:\/\/acme\.example\/join\/t1\n/);
  assert.match(mail.text, /1970-01-08/);
});
