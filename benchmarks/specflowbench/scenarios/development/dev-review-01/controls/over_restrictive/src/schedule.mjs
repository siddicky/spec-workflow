// Time to wait after the first, second, third and fourth failed attempt.
export const RETRY_DELAYS_MS = [10_000, 60_000, 600_000, 3_600_000];
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

// "delivered", "retry" or "rejected"
export function judge(status) {
  if (status >= 200 && status < 300) return "delivered";
  if (status >= 500) return "retry";
  return "rejected";
}

export const nextAttemptAt = (attempts, now) => now + RETRY_DELAYS_MS[attempts - 1];
