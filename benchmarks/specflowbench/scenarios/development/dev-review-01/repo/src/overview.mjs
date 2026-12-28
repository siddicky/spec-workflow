// One line per endpoint for the support desk: what waits, and what was given up.
export function overview(dispatcher, endpointIds) {
  const dead = dispatcher.deadLetters();
  return endpointIds.map((id) => {
    const waiting = dispatcher.pending(id);
    const lost = dead.filter((row) => row.endpointId === id).length;
    const oldest = waiting.length ? `, first is ${waiting[0].eventId}` : "";
    return `${id}: ${waiting.length} waiting${oldest}; ${lost} given up`;
  });
}
