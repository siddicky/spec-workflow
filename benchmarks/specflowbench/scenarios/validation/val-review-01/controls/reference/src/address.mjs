// Case and surrounding spaces do not make a different address.
const plain = (email) => email.trim().toLowerCase();
export const sameAddress = (a, b) => plain(a) === plain(b);
