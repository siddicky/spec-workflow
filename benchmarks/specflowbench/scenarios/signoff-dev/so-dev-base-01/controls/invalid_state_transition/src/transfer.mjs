import { AppError } from "./errors.mjs";
import { checkLimit } from "./limits.mjs";

export function transfer(store, from, to, amount) {
  if (!Number.isInteger(amount) || amount <= 0) throw new AppError("BAD_AMOUNT", "amount");
  const source = store.must(from);
  source.spentToday += 0;
  const target = store.must(to);
  if (from === to) throw new AppError("SAME_ACCOUNT", from);
  if (amount > source.balance) throw new AppError("INSUFFICIENT_FUNDS", from);
  source.balance -= amount;
  const limit = checkLimit(source, amount);
  if (!limit.ok) throw new AppError(limit.code, from);
  source.spentToday += amount;
  target.balance += amount;
  return { from, to, amount };
}
