import { TeamError } from "./errors.mjs";
import { sameAddress } from "./address.mjs";

// A member: { userId, email, role: "owner" | "admin" | "member", joinedAt }
export function createMembers() {
  const rows = new Map();
  return {
    add(member) {
      if (rows.has(member.userId)) throw new TeamError("ALREADY_MEMBER", `${member.userId} is a member`);
      rows.set(member.userId, { ...member });
    },
    get: (userId) => (rows.has(userId) ? { ...rows.get(userId) } : null),
    withEmail: (email) => [...rows.values()].find((m) => sameAddress(m.email, email)) ?? null,
    remove: (userId) => rows.delete(userId),
    count: () => rows.size,
    list: () => [...rows.values()].map((m) => ({ ...m })),
  };
}
