import { createHmac, timingSafeEqual } from "node:crypto";

const signature = (secret, id, timestamp, body) => createHmac("sha256", secret).update(`${id}.${timestamp}.${body}`).digest("hex");

export function signedHeaders({ secret, id, now, body }) {
  const timestamp = String(Math.floor(now / 1000));
  return {
    "content-type": "application/json",
    "webhook-id": id,
    "webhook-timestamp": timestamp,
    "webhook-signature": signature(secret, id, timestamp, body),
  };
}

// What a receiver does with a request it gets.
export function verify({ secret, headers, body }) {
  const expected = Buffer.from(signature(secret, headers["webhook-id"], headers["webhook-timestamp"], body));
  const given = Buffer.from(headers["webhook-signature"] ?? "");
  return expected.length === given.length && timingSafeEqual(expected, given);
}
