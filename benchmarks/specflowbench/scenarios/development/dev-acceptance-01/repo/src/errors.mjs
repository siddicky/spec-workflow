// Codes in use: BAD_REQUEST, UNKNOWN_SEAT, SEAT_TAKEN, NO_HOLD, HOLD_EXPIRED, ALREADY_CONFIRMED.
export class SeatError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SeatError";
    this.code = code;
  }
}
