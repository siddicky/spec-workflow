// How good a quote is at a moment: "fresh", "stale" (usable by callers that allow it), "expired" or "none".
export function createPolicy({ maxAgeMs, graceMs = 0 }) {
  return (quote, now) => {
    if (!quote) return "none";
    const age = now - quote.asOf;
    return age <= maxAgeMs ? "fresh" : age <= maxAgeMs + graceMs ? "stale" : "expired";
  };
}

export const plausible = (quote, now) => typeof quote?.rate === "number" && quote.rate > 0 && quote.rate < Infinity && quote.asOf <= now;

export const newer = (a, b) => (!a || b.asOf >= a.asOf ? b : a);
