// Events that still have to be delivered: one lane per endpoint, each in the order of publishing.
export function createQueue() {
  const lanes = new Map();
  return {
    add({ endpointId, eventId, body, now }) {
      if (!lanes.has(endpointId)) lanes.set(endpointId, { endpointId, sending: false, jobs: [] });
      lanes.get(endpointId).jobs.push({ endpointId, eventId, body, attempts: 0, nextAt: now });
    },
    lanes: () => [...lanes.values()],
    jobs: (endpointId) => lanes.get(endpointId)?.jobs ?? [],
  };
}
