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

  async function answer(job, now) {
    try { return (await send(request(job, now))).status; } catch { return 503; }
  }

  // The head of a lane leaves it only when it is settled.
  async function work(lane, now, summary) {
    lane.sending = true;
    while (lane.jobs.length && lane.jobs[0].nextAt <= now) {
      const job = lane.jobs[0], status = await answer(job, now), verdict = judge(status);
      job.attempts++;
      if (verdict === "retry" && job.attempts < MAX_ATTEMPTS) {
        job.nextAt = nextAttemptAt(job.attempts, now);
        summary.retried++;
        break;
      }
      lane.jobs.shift();
      if (verdict === "delivered") summary.delivered++;
      else { summary.dead++; bury(job, `status ${status}`); }
    }
    lane.sending = false;
  }

  return {
    // event: { id, type, data }
    publish({ endpointId, event, now }) {
      if (!event?.id || !event?.type) throw new CourierError("BAD_EVENT", "an event needs an id and a type");
      if (!endpoints.get(endpointId).enabled) throw new CourierError("ENDPOINT_DISABLED", `${endpointId} is disabled`);
      queue.add({ endpointId, eventId: event.id, body: JSON.stringify(event), now });
    },

    // Sends what is due, to all endpoints side by side. Resolves to { delivered, retried, dead }.
    async run(now) {
      const summary = { delivered: 0, retried: 0, dead: 0 };
      const idle = queue.lanes().filter((lane) => !lane.sending && endpoints.get(lane.endpointId).enabled);
      await Promise.all(idle.map((lane) => work(lane, now, summary)));
      return summary;
    },

    // Events not delivered yet: [{ eventId, attempts, nextAt }]
    pending: (endpointId) => queue.jobs(endpointId)
      .map(({ eventId, attempts, nextAt }) => ({ eventId, attempts, nextAt })),

    // Events given up on: [{ endpointId, eventId, attempts, reason }]
    deadLetters: () => dead.map((row) => ({ ...row })),
  };
}
