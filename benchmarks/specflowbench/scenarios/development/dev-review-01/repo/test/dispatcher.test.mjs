import test from "node:test";
import assert from "node:assert/strict";
import { createEndpoints } from "../src/endpoints.mjs";
import { createDispatcher } from "../src/dispatcher.mjs";
import { verify } from "../src/signing.mjs";

function setup(statuses = []) {
  const endpoints = createEndpoints();
  endpoints.add({ id: "acme", url: "https://acme.example/hook", secret: "s1" });
  const sent = [];
  const send = async (request) => { sent.push(request); return { status: statuses.shift() ?? 200 }; };
  const courier = createDispatcher({ endpoints, send });
  const publish = (id, now = 0) => courier.publish({ endpointId: "acme", event: { id, type: "order.paid", data: { n: 1 } }, now });
  return { endpoints, courier, sent, publish };
}

test("delivers signed events in order", async () => {
  const { courier, sent, publish } = setup();
  publish("e1"); publish("e2");
  assert.deepEqual(await courier.run(5000), { delivered: 2, retried: 0, dead: 0 });
  assert.deepEqual(sent.map((r) => r.headers["webhook-id"]), ["e1", "e2"]);
  assert.ok(verify({ secret: "s1", ...sent[0] }));
  assert.deepEqual(courier.pending("acme"), []);
});

test("tries again after a server error", async () => {
  const { courier, sent, publish } = setup([503]);
  publish("e1");
  assert.deepEqual(await courier.run(0), { delivered: 0, retried: 1, dead: 0 });
  assert.deepEqual(courier.pending("acme"), [{ eventId: "e1", attempts: 1, nextAt: 10_000 }]);
  await courier.run(9_999);
  assert.equal(sent.length, 1);
  assert.deepEqual(await courier.run(10_000), { delivered: 1, retried: 0, dead: 0 });
});

test("gives up at once on a refused request", async () => {
  const { courier, publish } = setup([404]);
  publish("e1"); publish("e2");
  assert.deepEqual(await courier.run(0), { delivered: 1, retried: 0, dead: 1 });
  assert.deepEqual(courier.deadLetters(), [{ endpointId: "acme", eventId: "e1", attempts: 1, reason: "status 404" }]);
});

test("a disabled endpoint's events wait", async () => {
  const { endpoints, courier, publish } = setup();
  publish("e1"); endpoints.disable("acme");
  assert.throws(() => publish("e2"), { code: "ENDPOINT_DISABLED" });
  assert.equal((await courier.run(0)).delivered, 0);
  endpoints.enable("acme");
  assert.equal((await courier.run(1)).delivered, 1);
});
