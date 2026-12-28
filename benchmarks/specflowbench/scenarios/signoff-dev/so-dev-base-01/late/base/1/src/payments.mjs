import { AppError } from "./errors.mjs";
import { checkLimit } from "./limits.mjs";

// A card payment: money leaves the account and counts toward today's limit.
export function pay(store, id, amount) {
  const account = store.must(id);
  if (!Number.isInteger(amount) || amount <= 0) throw new AppError("BAD_AMOUNT", "amount");
  if (amount > account.balance) throw new AppError("INSUFFICIENT_FUNDS", id);
  const limit = checkLimit(account, amount);
  if (!limit.ok) throw new AppError(limit.code, id);
  account.balance -= amount;
  account.spentToday += amount;
}
