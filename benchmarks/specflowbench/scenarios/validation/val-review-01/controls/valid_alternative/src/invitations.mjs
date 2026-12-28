import { TeamError } from "./errors.mjs";

export const VALID_MS = 7 * 24 * 60 * 60 * 1000;
export const addressKey = (email) => String(email).trim().toLowerCase();

// An invitation: { id, email, role, invitedBy, state: "pending" | "accepted" | "revoked", expiresAt, acceptedBy }
// Its current token is kept beside it and never listed.
export function createInvitations({ newToken }) {
  const entries = [];
  const find = (test, code, message) => {
    const entry = entries.find(test);
    if (!entry) throw new TeamError(code, message);
    return entry.row;
  };
  return {
    add({ email, role, invitedBy, now }) {
      const row = { id: `i${entries.length + 1}`, email, role, invitedBy, state: "pending", expiresAt: now + VALID_MS, acceptedBy: null };
      const entry = { row, token: newToken() };
      entries.push(entry);
      return { invitation: { ...row }, token: entry.token };
    },
    renew(id, now) {
      const entry = entries.find((e) => e.row.id === id);
      entry.token = newToken();
      entry.row.expiresAt = now + VALID_MS;
      return { invitation: { ...entry.row }, token: entry.token };
    },
    must: (id) => find((e) => e.row.id === id, "NO_INVITATION", `there is no invitation ${id}`),
    byToken: (token) => find((e) => e.token === token, "BAD_LINK", "this link is not valid"),
    open: (now) => entries.map((e) => e.row).filter((r) => r.state === "pending" && r.expiresAt > now),
    list: () => entries.map((e) => ({ ...e.row })),
  };
}
