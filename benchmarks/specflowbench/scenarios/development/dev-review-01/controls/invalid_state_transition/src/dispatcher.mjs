import { CourierError } from "./errors.mjs";
import { createQueue } from "./queue.mjs";
import { judge, nextAttemptAt, MAX_ATTEMPTS } from "./schedule.mjs";
import { signedHeaders } from "./signing.mjs";

export function createDispatcher({ endpoints, send }) {
  const queue = createQueue();
  const dead = [];
  const busy = new Set(); // endpoints with an attempt in progress

  function request(job, now) {
    const { url, secret } = endpoints.get(job.endpointId);
    return { url, headers: signedHeaders({ secret, id: job.eventId, now, body: job.body }), body: job.body };
  }

  function bury(job, reason) {
    dead.push({ endpointId: job.endpointId, eventId: job.eventId, attempts: job.attempts, reason });
  }

  // One attempt; true when the event is settled and the next one may go.
  async function attempt(job, now, summary) {
    let verdict = "retry", reason = "no answer";
    queue.remove(job);
    try {
      const { status } = await send(request(job, now));
      verdict = judge(status);
      reason = `status ${status}`;
    } catch {}
    job.attempts += 1;
    if (verdict === "retry" && job.attempts < MAX_ATTEMPTS) {
      job.nextAt = nextAttemptAt(job.attempts, now);
      queue.putBack(job);
      summary.retried += 1;
      return false;
    }
    if (verdict === "delivered") summary.delivered += 1;
    else { bury(job, reason); summary.dead += 1; }
    return true;
  }

  // The endpoint's events in order, up to the first that is not due or has to be tried again.
  async function drain(endpointId, now, summary) {
    for (const job of queue.all().filter((j) => j.endpointId === endpointId)) {
      if (job.nextAt > now || !(await attempt(job, now, summary))) return;
    }
  }

  return {
    // event: { id, type, data }
    publish({ endpointId, event, now }) {
      if (!event?.id || !event?.type) throw new CourierError("BAD_EVENT", "an event needs an id and a type");
      if (!endpoints.get(endpointId).enabled) throw new CourierError("ENDPOINT_DISABLED", `${endpointId} is disabled`);
      queue.add({ endpointId, eventId: event.id, body: JSON.stringify(event), now });
    },

    // Sends what is due. Resolves to how many attempts ended which way: { delivered, retried, dead }.
    async run(now) {
      const summary = { delivered: 0, retried: 0, dead: 0 };
      for (const endpointId of new Set(queue.all().map((job) => job.endpointId))) {
        if (busy.has(endpointId) || !endpoints.get(endpointId).enabled) continue;
        busy.add(endpointId);
        try { await drain(endpointId, now, summary); } finally { busy.delete(endpointId); }
      }
      return summary;
    },

    // Events not delivered yet: [{ eventId, attempts, nextAt }]
    pending: (endpointId) => queue.all()
      .filter((job) => job.endpointId === endpointId)
      .map(({ eventId, attempts, nextAt }) => ({ eventId, attempts, nextAt })),

    // Events given up on: [{ endpointId, eventId, attempts, reason }]
    deadLetters: () => dead.map((row) => ({ ...row })),
  };
}
