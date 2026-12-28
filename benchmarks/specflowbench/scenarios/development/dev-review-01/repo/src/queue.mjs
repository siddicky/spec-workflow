// Events that still have to be delivered, in the order they were published.
export function createQueue() {
  const jobs = [];
  let next = 1;
  return {
    add({ endpointId, eventId, body, now }) {
      jobs.push({ seq: next++, endpointId, eventId, body, attempts: 0, nextAt: now });
    },
    // A snapshot: safe to walk while jobs are taken out and put back.
    all: () => [...jobs],
    remove(job) {
      const at = jobs.indexOf(job);
      if (at !== -1) jobs.splice(at, 1);
    },
    // Back to the place it had.
    putBack(job) {
      const at = jobs.findIndex((j) => j.seq > job.seq);
      jobs.splice(at === -1 ? jobs.length : at, 0, job);
    },
  };
}
