export class RateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RateError";
    this.code = code;
  }
}
