// Codes in use: BAD_CURRENCY, BAD_AMOUNT, NO_RATE, STALE_RATE.
export class RateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RateError";
    this.code = code;
  }
}
