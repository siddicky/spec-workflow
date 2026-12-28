// Codes in use: BAD_CART, BAD_PROMO, UNKNOWN_CODE, DUPLICATE_ORDER, NO_ORDER.
export class ShopError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ShopError";
    this.code = code;
  }
}
