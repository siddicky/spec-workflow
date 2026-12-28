// Equal compute. Every episode of a scenario x repeat gets the same budget, in dollars or in tokens, in every arm.
// The rule is SIGNOFF-PROTOCOL.md, section Budget.
export const tokensOf = (c) => (Number.isFinite(c.input_tokens) && Number.isFinite(c.output_tokens) ? c.input_tokens + c.output_tokens : null);

export class Meter {
  // budget {unit: "usd"|"tokens", amount}; typical: the cost of one typical call in that unit;
  // ceilingUsd: the episode can never be charged beyond this (hard cap handed to the CLI call by call).
  constructor({ budget, typical, callUsd, ceilingUsd }) {
    if (!["usd", "tokens"].includes(budget.unit) || !(budget.amount > 0) || !(typical > 0)) throw new Error("budget needs a unit, a positive amount and a positive typical call cost");
    Object.assign(this, { budget, typical, callUsd, ceilingUsd, spent: { usd: 0, tokens: 0 }, calls: [], unmetered: false });
  }
  remaining() { const s = this.spent[this.budget.unit]; return s === null ? null : this.budget.amount - s; }
  // May another model call start?
  canCall() { return !this.unmetered && this.remaining() >= this.typical && this.cap() > 0; }
  cap() { return Math.min(this.callUsd, this.ceilingUsd - (this.spent.usd ?? this.ceilingUsd)); }
  record(role, call) {
    const usd = Number.isFinite(call.cost_usd) ? call.cost_usd : null, tokens = tokensOf(call);
    this.calls.push({ role, ...call, cost_usd: usd });
    this.spent.usd = this.spent.usd === null || usd === null ? null : this.spent.usd + usd;
    this.spent.tokens = this.spent.tokens === null || tokens === null ? null : this.spent.tokens + tokens;
    if (usd === null || tokens === null) this.unmetered = true; // what is left cannot be known: no further call starts
  }
  unknown(role) { this.record(role, { cost_usd: null, input_tokens: null, output_tokens: null }); }
  summary() {
    const s = this.spent[this.budget.unit];
    return { unit: this.budget.unit, planned: this.budget.amount, spent_usd: this.spent.usd, spent_tokens: this.spent.tokens,
      unspent: s === null ? null : Math.max(0, this.budget.amount - s), overshoot: s === null ? null : Math.max(0, s - this.budget.amount), unmetered: this.unmetered };
  }
}
