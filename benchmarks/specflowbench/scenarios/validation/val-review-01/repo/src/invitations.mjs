import { TeamError } from "./errors.mjs";

export const VALID_MS = 7 * 24 * 60 * 60 * 1000;

// An invitation: { id, email, role, invitedBy, state: "pending" | "accepted" | "revoked", expiresAt, acceptedBy }
export function createInvitations({ newToken }) {
  const rows = new Map();
  const links = new Map(); // token -> invitation id
  let next = 1;
  return {
    open({ email, role, invitedBy, now }) {
      const row = { id: `i${next++}`, email, role, invitedBy, state: "pending", expiresAt: now + VALID_MS, acceptedBy: null };
      rows.set(row.id, row);
      return row;
    },
    // A new link for the invitation; returns its token.
    link(row) {
      const token = newToken();
      links.set(token, row.id);
      return token;
    },
    must(id) {
      const row = rows.get(id);
      if (!row) throw new TeamError("NO_INVITATION", `there is no invitation ${id}`);
      return row;
    },
    byToken(token) {
      const row = rows.get(links.get(token));
      if (!row) throw new TeamError("BAD_LINK", "this link is not valid");
      return row;
    },
    pending: () => [...rows.values()].filter((r) => r.state === "pending"),
    list: () => [...rows.values()].map((r) => ({ ...r })),
  };
}
