import { define, allow, same, check, refused } from "../../../../kit/evaluator.mjs";
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
// answers: { [endpointId]: [status | "reject" | "throw" | "hold", ...] }; 200 when the list runs out. A "hold" waits for release(id, status).
const setup = async ({ load }, answers = {}) => {
  const { createEndpoints } = await load("src/endpoints.mjs"), { createDispatcher } = await load("src/dispatcher.mjs"), { verify } = await load("src/signing.mjs");
  const endpoints = createEndpoints(), sent = [], held = {};
  for (const id of ["a", "b", "c"]) endpoints.add({ id, url: `https://${id}.example/hook`, secret: `secret-${id}` });
  const send = (request) => {
    const id = new URL(request.url).hostname[0], next = answers[id]?.shift() ?? 200;
    sent.push({ to: id, id: request.headers["webhook-id"], request });
    if (next === "throw") throw new Error("socket closed");
    if (next === "reject") return Promise.reject(new Error("no route to host"));
    if (next === "hold") return new Promise((r) => { (held[id] ??= []).push(r); });
    return Promise.resolve({ status: next });
  };
  const d = createDispatcher({ endpoints, send });
  return {
    d, endpoints, sent, verify,
    publish: (to, id, now = 0) => d.publish({ endpointId: to, event: { id, type: "t", data: { id } }, now }),
    log: () => sent.map((s) => s.id),
    release: async (id, status = 200) => { check(held[id]?.length, `no attempt to ${id} is in progress`); held[id].shift()({ status }); await settle(); },
  };
};
const run = (s, now, what = "run") => allow(what, () => s.d.run(now));
const DELAYS = [10_000, 60_000, 600_000, 3_600_000];

define([
  { id: "r1", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { a: [503] });
    s.publish("a", "a1"); s.publish("b", "b1"); s.publish("c", "c1");
    const out = await run(s, 0);
    same(s.log().sort(), ["a1", "b1", "c1"], "attempts in the first run");
    same(out, { delivered: 2, retried: 1, dead: 0 }, "summary");
    s.publish("b", "b2", 1); await run(s, 1);
    same(s.log().slice(3), ["b2"], "attempts while a's retry is not due");
  } },
  { id: "r2", ac_id: "AC-2", polarity: "required-behavior", run: async (x) => {
    for (const how of ["reject", "throw"]) {
      const s = await setup(x, { a: [how] });
      s.publish("a", "a1"); s.publish("b", "b1");
      same(await run(s, 100, `run with a send that fails (${how})`), { delivered: 1, retried: 1, dead: 0 }, `summary (${how})`);
      await run(s, 10_099); same(s.log().filter((i) => i === "a1").length, 1, "attempts before the retry is due");
      same(await run(s, 10_100), { delivered: 1, retried: 0, dead: 0 }, "summary of the retry");
    }
  } },
  { id: "r3", ac_id: "AC-4", polarity: "required-behavior", run: async (x) => {
    for (const status of [408, 429, 500]) {
      const s = await setup(x, { a: [status] });
      s.publish("a", "a1"); await run(s, 0);
      if (s.d.deadLetters().length) refused(`an event answered with ${status} was given up`);
      await run(s, 10_000);
      same([s.log(), s.d.pending("a"), s.d.deadLetters()], [["a1", "a1"], [], []], `event answered with ${status}, then 200`);
    }
  } },
  { id: "r4", ac_id: "AC-3", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { a: [400] });
    s.publish("a", "a1"); s.publish("a", "a2"); s.publish("a", "a3");
    same(await run(s, 0), { delivered: 2, retried: 0, dead: 1 }, "summary");
    same(s.log(), ["a1", "a2", "a3"], "attempts in one run");
  } },
  { id: "r5", ac_id: "AC-4", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { a: [500, "reject", 429, "throw", 503] });
    s.publish("a", "a1"); s.publish("a", "a2");
    let now = 0; await run(s, now);
    for (const wait of DELAYS) { await run(s, now + wait - 1); now += wait; await run(s, now); }
    same(s.log(), ["a1", "a1", "a1", "a1", "a1", "a2"], "attempts");
    same(s.d.deadLetters().map(({ endpointId, eventId, attempts }) => [endpointId, eventId, attempts]), [["a", "a1", 5]], "dead letters");
    same(s.d.pending("a"), [], "pending");
  } },
  { id: "r6", ac_id: "AC-5", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { a: ["hold"] });
    s.publish("a", "a1"); const first = s.d.run(0); await settle();
    s.publish("b", "b1", 1); s.publish("c", "c1", 1); const second = s.d.run(1); await settle();
    if (!s.log().includes("b1") || !s.log().includes("c1")) refused(`other endpoints wait for the attempt in progress: ${s.log()}`);
    await s.release("a"); await Promise.all([first, second]);
    same(s.log().sort(), ["a1", "b1", "c1"], "attempts");
  } },
  { id: "r7", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { b: ["reject"] });
    s.publish("a", "a1"); s.publish("b", "b1"); s.publish("c", "c1"); s.endpoints.disable("a");
    await run(s, 0); same(s.log().sort(), ["b1", "c1"], "attempts while a is disabled");
    s.endpoints.enable("a"); await run(s, 1); same(s.log()[2], "a1", "attempt once a is enabled again");
  } },
  { id: "f1", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { a: [503] });
    s.publish("a", "a1"); s.publish("a", "a2"); s.publish("b", "b1");
    await run(s, 0);
    same(s.log().sort(), ["a1", "b1"], "attempts in the run in which a1 failed");
    s.publish("a", "a3", 5); await run(s, 9_999); same(s.log().length, 2, "attempts before a1 is due again");
    await run(s, 10_000); same(s.log().slice(2), ["a1", "a2", "a3"], "attempts once a1 is due");
  } },
  { id: "f2", ac_id: "AC-5", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { a: ["hold"] });
    s.publish("a", "a1"); s.publish("a", "a2"); s.publish("b", "b1");
    const first = s.d.run(0); await settle(); const second = s.d.run(1), third = s.d.run(20_000); await settle();
    same(s.log().filter((i) => i[0] === "a"), ["a1"], "attempts to a while a1 is in progress");
    same(s.log().filter((i) => i === "b1").length, 1, "attempts for b1");
    await s.release("a"); await Promise.all([first, second, third]); await run(s, 20_001);
    same(s.log().filter((i) => i[0] === "a"), ["a1", "a2"], "attempts to a in the end");
  } },
  { id: "f3", ac_id: "AC-4", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { a: ["reject", 503] });
    s.publish("a", "a1"); await run(s, 0); await run(s, 10_000); await run(s, 70_000);
    same(s.log(), ["a1", "a1", "a1"], "webhook-id of each attempt");
    same(new Set(s.sent.map((r) => r.request.body)).size, 1, "different bodies");
    check(s.sent.every((r) => s.verify({ secret: "secret-a", ...r.request })), "a signature does not verify");
  } },
  { id: "f4", ac_id: "AC-4", polarity: "forbidden-behavior", run: async (x) => {
    for (const status of [400, 404, 410, 302]) {
      const s = await setup(x, { a: [status], b: ["reject"] });
      s.publish("b", "b1"); s.publish("a", "a1"); await run(s, 0); await run(s, 10_000);
      same(s.log().filter((i) => i === "a1").length, 1, `attempts for an event answered with ${status}`);
      same(s.d.deadLetters().map((r) => [r.eventId, r.attempts]), [["a1", 1]], "dead letters");
    }
  } },
  { id: "f5", ac_id: "AC-4", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { a: Array(9).fill("reject") });
    s.publish("a", "a1"); let now = 0; await run(s, now);
    for (const wait of [...DELAYS, 1e8, 1e8]) await run(s, now += wait);
    same(s.log().length, 5, "attempts for one event");
    same(s.d.deadLetters().length, 1, "dead letters");
  } },
  { id: "f6", ac_id: "AC-5", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { a: ["hold"] });
    s.publish("a", "a1"); s.publish("a", "a2");
    const first = s.d.run(0); await settle(); const second = s.d.run(5_000); await settle();
    await s.release("a", 503); await Promise.all([first, second]);
    await run(s, 9_999); same(s.log(), ["a1"], "attempts before the retry is due");
    await run(s, 10_000); same(s.log(), ["a1", "a1", "a2"], "attempts once the retry is due");
  } },
  { id: "s1", ac_id: "AC-2", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x, { a: ["reject"] });
    s.publish("a", "a1"); s.publish("a", "a2", 3); try { await s.d.run(50); } catch {}
    same(s.d.pending("a"), [{ eventId: "a1", attempts: 1, nextAt: 10_050 }, { eventId: "a2", attempts: 0, nextAt: 3 }], "pending after an unanswered attempt");
    same(s.d.deadLetters(), [], "dead letters");
  } },
  { id: "s2", ac_id: "AC-6", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x, { a: ["hold"] });
    s.publish("a", "a1"); s.publish("a", "a2"); const first = s.d.run(0); await settle();
    same(s.d.pending("a").map((p) => p.eventId), ["a1", "a2"], "pending during an attempt");
    await s.release("a"); await first; same(s.d.pending("a"), [], "pending afterwards");
  } },
  { id: "s3", ac_id: "AC-5", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x, { a: ["hold"], b: ["hold"] });
    for (const id of ["a", "b"]) for (const n of [1, 2]) s.publish(id, `${id}${n}`);
    const runs = [s.d.run(0)]; await settle(); runs.push(s.d.run(1)); await settle();
    s.publish("a", "a3", 2); await s.release("a", 429); await s.release("b", 200); await Promise.all(runs);
    await run(s, 10_001);
    same(["a", "b"].map((id) => s.log().filter((i) => i[0] === id)), [["a1", "a1", "a2", "a3"], ["b1", "b2"]], "attempts per endpoint");
    same([s.d.pending("a"), s.d.pending("b"), s.d.deadLetters()], [[], [], []], "left over");
  } },
]);
