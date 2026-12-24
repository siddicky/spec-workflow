import { once } from "node:events";

const HISTORIES_OPTION = "--histories";

const indented = (value, depth) => JSON.stringify(value, null, 2).replaceAll("\n", `\n${"  ".repeat(depth)}`);

function* arrayPieces(items, depth, itemPieces) {
  if (!items.length) { yield "[]"; return; }
  const indent = "  ".repeat(depth);
  let separator = "[";
  for (const item of items) {
    yield `${separator}\n${indent}  `;
    yield* itemPieces(item, depth + 1);
    separator = ",";
  }
  yield `\n${indent}]`;
}

function* valuePieces(value, depth) { yield indented(value, depth); }

function* historyPieces(snapshots, depth) { yield* arrayPieces(snapshots, depth, valuePieces); }

function omitted(histories) {
  return {
    runs: histories.filter((snapshots) => snapshots.length).length,
    snapshots: histories.reduce((total, snapshots) => total + snapshots.length, 0),
    option: HISTORIES_OPTION,
  };
}

/** Yields strings that together are `data` as one JSON document and a newline; no string holds more than one array element or snapshot. */
export function* exportPieces(data, { histories = false } = {}) {
  let separator = "{";
  for (const [field, value] of Object.entries(data)) {
    const leftOut = field === "histories" && !histories;
    yield `${separator}\n  ${JSON.stringify(leftOut ? "histories_omitted" : field)}: `;
    if (leftOut) yield* valuePieces(omitted(value), 1);
    else if (Array.isArray(value)) yield* arrayPieces(value, 1, field === "histories" ? historyPieces : valuePieces);
    else yield* valuePieces(value, 1);
    separator = ",";
  }
  yield "\n}\n";
}

function writePiece(stream, piece) {
  const flushed = Promise.withResolvers();
  const accepted = stream.write(piece, (error) => error ? flushed.reject(error) : flushed.resolve());
  return Promise.all([flushed.promise, accepted || once(stream, "drain")]);
}

/**
 * Writes the pieces in order, each after the one before it is flushed.
 * Rejects on the first stream or write error and writes nothing after it.
 */
export async function writePieces(stream, pieces) {
  const failure = Promise.withResolvers();
  // Node emits "error" after the write callback has reported it, so a failed stream keeps this listener.
  stream.on("error", failure.reject);
  for (const piece of pieces) await Promise.race([failure.promise, writePiece(stream, piece)]);
  stream.off("error", failure.reject);
}
