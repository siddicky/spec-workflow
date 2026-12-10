// The top-level tracker fields a REFUSED call may change, and the one place that says so.
//
// A refused tool call must leave the tracker's authoritative state byte-equal. "Authoritative state" is the tracker JSON minus
// DIAGNOSTIC_FIELDS: both impl-seq backends' raw() delete exactly these keys before they compare, and test/refused-state.test.mjs
// checks the list against the server's own source lines. Each field maps to the line of the pinned server that writes it
// (relative to the review-tracker directory); the writes happen on any path that pushes an event and saves, a refusal included
// (an error handler may record why it refused and save before it throws).
//
//   events             server/review-tracker.mjs:494-505   pushEvent appends {ts, cycle, what}
//   revision           server/review-tracker.mjs:463       saveRunLocked bumps it on every save
//   ready_log          server/ready-time.mjs:256           recordEvent steps through explicitStore, whose open() appends the row
//                                                          (markReady's own push at :864 is not on a refused call's path)
//   ready_ctx          server/ready-time.mjs:930           recordEvent keeps its machine state between events
//   ready_log_dropped  server/ready-time.mjs:843           capLog counts the rows it trims
//
// The route_wave proposal save (server/impl.mjs:4213) is NOT diagnostic. Every route_wave refusal before that save throws before it,
// so a refusal there changes nothing. After it the call can still be refused by a later Git lookup or by the second save
// (server/impl.mjs:4258, :4202-4292): a post-save refusal window. Proposals saved there are authoritative, not diagnostic; they stay
// in tracker.json and impl-seq treats a refused route_wave that changed them as a failure. That window is known issue KI-1
// (.claude/specs/s01-property-reliability.known-issues.md) and gets no new mechanism here.

export const DIAGNOSTIC_FIELDS = Object.freeze({
  events: "server/review-tracker.mjs:494-505",
  revision: "server/review-tracker.mjs:463",
  ready_log: "server/ready-time.mjs:256",
  ready_ctx: "server/ready-time.mjs:930",
  ready_log_dropped: "server/ready-time.mjs:843",
});

// the tracker JSON text with every diagnostic field removed: what two states are compared on
export function authoritative(state) {
  const s = { ...state };
  for (const f of Object.keys(DIAGNOSTIC_FIELDS)) delete s[f];
  return JSON.stringify(s);
}
