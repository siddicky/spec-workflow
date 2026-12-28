// Codes in use: DUPLICATE_ENDPOINT, UNKNOWN_ENDPOINT, ENDPOINT_DISABLED, BAD_EVENT.
export class CourierError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CourierError";
    this.code = code;
  }
}
