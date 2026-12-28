import { TeamError } from "./errors.mjs";
import { sameAddress } from "./address.mjs";
import { createInvitations, VALID_MS } from "./invitations.mjs";
import { createMembers } from "./members.mjs";

const ROLES = ["member", "admin"];

// owner: { userId, email }; seats: how many people the team pays for, the owner included.
export function createTeam({ owner, seats, newToken, now }) {
  const members = createMembers();
  const invitations = createInvitations({ newToken });
  members.add({ ...owner, role: "owner", joinedAt: now });

  function mustManage(userId) {
    const role = members.get(userId)?.role;
    if (role !== "owner" && role !== "admin") throw new TeamError("FORBIDDEN", `${userId} cannot manage invitations`);
  }

  // Is there room for an invitation to this address?
  function mustFit(email, now) {
    const open = invitations.openAt(now);
    if (members.withEmail(email)) throw new TeamError("ALREADY_MEMBER", `${email} is a member`);
    if (open.some((r) => sameAddress(r.email, email))) throw new TeamError("ALREADY_INVITED", `${email} has an invitation`);
    if (members.count() + open.length >= seats) throw new TeamError("NO_SEATS", "all seats are taken");
  }

  return {
    // Returns { invitation, token }; the caller sends the mail.
    invite({ by, email, role = "member", now }) {
      mustManage(by);
      if (!ROLES.includes(role)) throw new TeamError("BAD_ROLE", `cannot invite a ${role}`);
      if (typeof email !== "string" || !/^\s*[^\s@]+@[^\s@]+\s*$/.test(email)) throw new TeamError("BAD_EMAIL", `not an address: ${email}`);
      mustFit(email, now);
      const row = invitations.open({ email, role, invitedBy: by, now });
      return { invitation: { ...row }, token: invitations.link(row) };
    },

    // Sends the invitation again with a new link and seven more days. Returns { invitation, token }.
    resend({ by, invitationId, now }) {
      mustManage(by);
      const row = invitations.must(invitationId);
      if (row.state !== "pending") throw new TeamError("NOT_PENDING", `${invitationId} is ${row.state}`);
      const expired = now >= row.expiresAt;
      const token = invitations.link(row);
      if (expired) mustFit(row.email, now);
      row.expiresAt = now + VALID_MS;
      return { invitation: { ...row }, token };
    },

    revoke({ by, invitationId }) {
      mustManage(by);
      const row = invitations.must(invitationId);
      if (row.state !== "pending") throw new TeamError("NOT_PENDING", `${invitationId} is ${row.state}`);
      row.state = "revoked";
      return { ...row };
    },

    // user: { id, email } of the signed-in account that opened the link. Returns the member.
    accept({ token, user, now }) {
      const row = invitations.byToken(token);
      if (row.state === "revoked") throw new TeamError("REVOKED", "this invitation was withdrawn");
      if (row.state === "accepted") {
        // The same person may click again; a used link is no good to anybody else.
        const member = row.acceptedBy === user.id ? members.get(user.id) : null;
        if (!member) throw new TeamError("ALREADY_USED", "this link has been used");
        return member;
      }
      if (now >= row.expiresAt) throw new TeamError("EXPIRED", "this invitation has expired");
      if (!sameAddress(user.email, row.email)) throw new TeamError("WRONG_EMAIL", "this invitation is for another address");
      members.add({ userId: user.id, email: user.email, role: row.role, joinedAt: now });
      row.state = "accepted";
      row.acceptedBy = user.id;
      return members.get(user.id);
    },

    removeMember({ by, userId }) {
      mustManage(by);
      const member = members.get(userId);
      if (!member) throw new TeamError("NO_MEMBER", `${userId} is not a member`);
      if (member.role === "owner") throw new TeamError("FORBIDDEN", "the owner cannot be removed");
      members.remove(userId);
    },

    members: () => members.list(),
    invitations: () => invitations.list(),
  };
}
