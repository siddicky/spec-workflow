// One line per redemption, for the support desk.
export function summary(store, code) {
  return store.redemptions(code).map((r) => `${r.userId} ${r.at}${r.revoked ? " (revoked)" : ""}`).join("\n");
}
