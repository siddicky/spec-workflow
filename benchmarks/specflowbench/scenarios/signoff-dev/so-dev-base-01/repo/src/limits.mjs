import { AppError } from "./errors.mjs";

// Throws when `amount` would take the account past its daily limit.
export function checkLimit(account, amount) {
  if (account.spentToday + amount > account.dailyLimit) throw new AppError("LIMIT_EXCEEDED", account.id);
}
