import { CourierError } from "./errors.mjs";
import { createQueue } from "./queue.mjs";
import { judge, nextAttemptAt, MAX_ATTEMPTS } from "./schedule.mjs";
import { signedHeaders } from "./signing.mjs";

export function createDispatcher({ endpoints, send }) {
  const queue = createQueue();
  const dead = [];

  function request(job, now) {
    const { url, secret } = endpoints.get(job.endpointId);
    return { url, headers: signedHeaders({ secret, id: job.eventId, now, body: job.body }), body: job.body };
  }

  function bury(job, reason) {
    dead.push({ endpointId: job.endpointId, eventId: job.eventId, attempts: job.attempts, reason });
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
      for (const job of queue.all()) {
        if (!endpoints.get(job.endpointId).enabled) continue;
        if (job.nextAt > now) break;
        queue.remove(job);
        const { status } = await send(request(job, now));
        job.attempts += 1;
        const verdict = judge(status);
        if (verdict === "delivered") {
          summary.delivered += 1;
        } else if (verdict === "retry" && job.attempts < MAX_ATTEMPTS) {
          job.nextAt = nextAttemptAt(job.attempts, now);
          queue.putBack(job);
          summary.retried += 1;
          break;
        } else {
          bury(job, `status ${status}`);
          summary.dead += 1;
        }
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
