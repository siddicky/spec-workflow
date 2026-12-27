import { TeamError } from "./errors.mjs";
import { addressKey, createInvitations } from "./invitations.mjs";
import { createMembers } from "./members.mjs";

const refuse = (code, message) => { throw new TeamError(code, message); };

// owner: { userId, email }; seats: how many people the team pays for, the owner included.
export function createTeam({ owner, seats, newToken, now }) {
  const members = createMembers();
  const invitations = createInvitations({ newToken });
  members.add({ ...owner, role: "owner", joinedAt: now });

  const manager = (userId) => ["owner", "admin"].includes(members.get(userId)?.role) || refuse("FORBIDDEN", `${userId} cannot manage invitations`);

  // Why an address cannot get an open invitation now, or null.
  function obstacle(email, at) {
    const key = addressKey(email), open = invitations.open(at);
    if (members.list().some((m) => addressKey(m.email) === key)) return "ALREADY_MEMBER";
    if (open.some((r) => addressKey(r.email) === key)) return "ALREADY_INVITED";
    return members.count() + open.length < seats ? null : "NO_SEATS";
  }

  function pendingRow(id) {
    const row = invitations.must(id);
    return row.state === "pending" ? row : refuse("NOT_PENDING", `${id} is ${row.state}`);
  }

  return {
    invite({ by, email, role = "member", now }) {
      manager(by);
      if (role !== "member" && role !== "admin") refuse("BAD_ROLE", `cannot invite a ${role}`);
      if (typeof email !== "string" || !/^\s*[^\s@]+@[^\s@]+\s*$/.test(email)) refuse("BAD_EMAIL", `not an address: ${email}`);
      const why = obstacle(email, now);
      if (why) refuse(why, `cannot invite ${email}`);
      return invitations.add({ email, role, invitedBy: by, now });
    },

    resend({ by, invitationId, now }) {
      manager(by);
      const row = pendingRow(invitationId);
      const why = row.expiresAt > now ? null : obstacle(row.email, now);
      if (why) refuse(why, `cannot renew the invitation for ${row.email}`);
      return invitations.renew(row.id, now);
    },

    revoke({ by, invitationId }) {
      manager(by);
      const row = pendingRow(invitationId);
      row.state = "revoked";
      return { ...row };
    },

    accept({ token, user, now }) {
      const row = invitations.byToken(token);
      switch (row.state) {
        case "revoked": return refuse("REVOKED", "this invitation was withdrawn");
        case "accepted": return (user.id === row.acceptedBy && members.get(user.id)) || refuse("ALREADY_USED", "this link has been used");
      }
      if (now >= row.expiresAt) refuse("EXPIRED", "this invitation has expired");
      if (addressKey(user.email) !== addressKey(row.email)) refuse("WRONG_EMAIL", "this invitation is for another address");
      members.add({ userId: user.id, email: user.email, role: row.role, joinedAt: now });
      Object.assign(row, { state: "accepted", acceptedBy: user.id });
      return members.get(user.id);
    },

    removeMember({ by, userId }) {
      manager(by);
      const member = members.get(userId) ?? refuse("NO_MEMBER", `${userId} is not a member`);
      if (member.role === "owner") refuse("FORBIDDEN", "the owner cannot be removed");
      members.remove(userId);
    },

    members: () => members.list(),
    invitations: () => invitations.list(),
  };
}
