// Codes in use: BAD_NAME, BAD_USAGE.
export class LogError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LogError";
    this.code = code;
  }
}
