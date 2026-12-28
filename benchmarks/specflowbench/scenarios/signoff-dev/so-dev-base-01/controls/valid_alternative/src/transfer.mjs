import { AppError } from "./errors.mjs";
import { pay } from "./payments.mjs";

// A transfer is a payment out of one account, then a credit: every rule of a payment applies.
export function transfer(store, from, to, amount) {
  const target = store.must(to);
  if (from === to) throw new AppError("SAME_ACCOUNT", from);
  pay(store, from, amount);
  target.balance += amount;
  return { from, to, amount };
}
