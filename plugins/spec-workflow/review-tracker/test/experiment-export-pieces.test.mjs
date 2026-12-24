import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { constants } from "node:buffer";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { exportExperiment } from "../server/experiment.mjs";
import { exportPieces, writePieces } from "../server/experiment-export.mjs";

const CLI = fileURLToPath(new URL("../bin/experiment.mjs", import.meta.url));
const DOCS = fileURLToPath(new URL("../../../../docs/experiments.md", import.meta.url));
const OLDER_ONLY = "marker-of-an-older-snapshot";
const MIB = 1024 * 1024;

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

function emptyArchive(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-export-pieces-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeJson(path.join(root, "manifest.json"), { schema_version: 1, study_id: "pieces", episode_id: "episode-1", workflow: { light: false } });
  return root;
}

const snapshotOf = (runId, revision, extra = {}) => ({
  captured_at: `2026-12-01T00:00:0${revision}.000Z`,
  state: {
    run_id: runId,
    revision,
    lanes: { codex: { role: "discover", results: [{ task: { attempt_id: `${runId}-attempt`, prompt_file: "/absent/prompt.md", assigned_at: "2026-12-01T00:00:00Z" }, returned_at: "2026-12-01T00:00:05Z" }] } },
    ...extra,
  },
  artifacts: [{ path: "/absent/output.md", status: "unavailable" }],
});

function smallArchive(t) {
  const root = emptyArchive(t);
  for (const [runId, revisions] of [["run-a", 3], ["run-b", 2]])
    for (let revision = 0; revision < revisions; revision++)
      writeJson(path.join(root, "runs", runId, `${revision}.json`), snapshotOf(runId, revision, runId === "run-a" && revision === 0 ? { note: OLDER_ONLY } : {}));
  for (const n of [1, 2])
    writeJson(path.join(root, "observations", `o-${n}.json`), { id: `o-${n}`, kind: "checkpoint", recorded_at: `2026-12-01T00:01:0${n}.000Z`, data: { text: "line one\nline \"two\"" } });
  return root;
}

const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

function parsedExport(...args) {
  const r = cli("export", ...args);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.ok(r.stdout.endsWith("}\n"));
  return { text: r.stdout, data: JSON.parse(r.stdout) };
}

const without = (value, ...fields) => Object.fromEntries(Object.entries(value).filter(([field]) => !fields.includes(field)));

test("P-7.1 a plain export holds everything but the histories and says what it left out", (t) => {
  const root = smallArchive(t);
  const { text, data } = parsedExport(root);
  const expected = {
    ...without(exportExperiment(root), "histories", "exported_at"),
    histories_omitted: { runs: 2, snapshots: 5, option: "--histories" },
  };
  assert.deepEqual(without(data, "exported_at"), expected);
  assert.equal(new Date(data.exported_at).toISOString(), data.exported_at);
  assert.deepEqual(Object.keys(data), ["schema_version", "exported_at", "manifest", "runs", "calls", "observations", "histories_omitted", "diagnostics", "limitations"]);
  assert.ok(!text.includes(OLDER_ONLY));
});

test("P-7.1 a run without a snapshot is not counted", () => {
  const data = { manifest: null, histories: [[], [{ n: 1 }, { n: 2 }]], diagnostics: [] };
  assert.deepEqual(JSON.parse([...exportPieces(data)].join("")), {
    manifest: null,
    histories_omitted: { runs: 1, snapshots: 2, option: "--histories" },
    diagnostics: [],
  });
  assert.deepEqual(JSON.parse([...exportPieces(data, { histories: true })].join("")), data);
});

test("P-7.2 --histories before or after the path writes everything", (t) => {
  const root = smallArchive(t);
  const expected = without(exportExperiment(root), "exported_at");
  for (const args of [[root, "--histories"], ["--histories", root]]) {
    const { text, data } = parsedExport(...args);
    assert.deepEqual(without(data, "exported_at"), expected);
    assert.ok(text.includes(OLDER_ONLY));
  }
});

test("P-7.2 an unknown option is refused with the usage line", (t) => {
  const root = smallArchive(t);
  for (const args of [[root, "--history"], ["--history", root], ["--histories", root, "--history"], ["--histories"]]) {
    const r = cli("export", ...args);
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^Usage: [^\n]*--histories[^\n]*\n$/);
  }
});

test("P-7.2 no piece holds more than one element", () => {
  const elements = (name, count) => Array.from({ length: count }, (_, n) => ({ element: `${name}-${n}` }));
  const data = { runs: elements("run", 3), histories: [elements("a", 3), elements("b", 2)], diagnostics: elements("diagnostic", 4) };
  const pieces = [...exportPieces(data, { histories: true })];
  const counts = pieces.map((piece) => piece.split('"element"').length - 1);
  assert.equal(Math.max(...counts), 1);
  assert.equal(counts.reduce((sum, count) => sum + count, 0), 12);
});

const LONG_RUN = 1000;
const X = "x".charCodeAt(0);

function paddingCollapser() {
  const kept = [];
  let run = 0;
  const endRun = () => {
    if (run) kept.push(Buffer.from(run >= LONG_RUN ? `x${run}` : "x".repeat(run)));
    run = 0;
  };
  return {
    add(chunk) {
      let at = 0;
      while (at < chunk.length) {
        const start = at;
        if (chunk[at] === X) {
          while (at < chunk.length && chunk[at] === X) at++;
          run += at - start;
        } else {
          endRun();
          const next = chunk.indexOf(X, at);
          at = next === -1 ? chunk.length : next;
          kept.push(Buffer.from(chunk.subarray(start, at)));
        }
      }
    },
    text() {
      endRun();
      return Buffer.concat(kept).toString("utf8");
    },
  };
}

async function collapsedExport(...args) {
  const child = spawn(process.execPath, [CLI, "export", ...args], { stdio: ["ignore", "pipe", "pipe"] });
  const closed = once(child, "close");
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const collapser = paddingCollapser();
  let bytes = 0;
  for await (const chunk of child.stdout) {
    bytes += chunk.length;
    collapser.add(chunk);
  }
  const [code] = await closed;
  assert.equal(code, 0, stderr);
  const text = collapser.text();
  assert.ok(text.length < MIB, `${text.length} characters are left`);
  return { bytes, data: JSON.parse(text) };
}

test("P-7.3 a full export longer than the longest string is complete", async (t) => {
  const root = emptyArchive(t);
  const size = 20 * MIB;
  const count = 28;
  const bare = JSON.stringify({ ...snapshotOf("run-large", 0), padding: "" });
  const padding = size - Buffer.byteLength(bare);
  const source = path.join(root, "runs", "run-large", "00.json");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, bare.replace('"padding":""', () => `"padding":"${"x".repeat(padding)}"`));
  assert.equal(fs.statSync(source).size, size);
  for (let n = 1; n < count; n++) fs.linkSync(source, path.join(path.dirname(source), `${String(n).padStart(2, "0")}.json`));

  const full = await collapsedExport(root, "--histories");
  assert.ok(full.bytes > constants.MAX_STRING_LENGTH, `${full.bytes} bytes`);
  const expected = { ...JSON.parse(bare), padding: `x${padding}` };
  assert.equal(full.data.histories.length, 1);
  assert.equal(full.data.histories[0].length, count);
  for (const snapshot of full.data.histories[0]) assert.deepEqual(snapshot, expected);

  const plain = await collapsedExport(root);
  assert.deepEqual(plain.data.histories_omitted, { runs: 1, snapshots: count, option: "--histories" });
  assert.deepEqual(without(full.data, "exported_at", "histories"), without(plain.data, "exported_at", "histories_omitted"));
});

test("P-7.4 a closed reader ends the export with a failure", async (t) => {
  const root = smallArchive(t);
  for (const args of [[root], [root, "--histories"]]) {
    const child = spawn(process.execPath, [CLI, "export", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.destroy();
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const [code, signal] = await once(child, "close");
    assert.equal(signal, null);
    assert.notEqual(code, 0);
    assert.match(stderr, /^[^\n]+\n$/);
  }
});

const INJECTED = new Error("injected write failure");
const FAILURES = {
  "callback at once": (stream, done) => done(INJECTED),
  "callback later": (stream, done) => setImmediate(done, INJECTED),
  "error event only": (stream) => stream.destroy(INJECTED),
};

class Recorder extends Writable {
  attempts = 0;
  reached = 0;
  written = [];
  wroteBeforeDrain = false;

  constructor({ highWaterMark, failAt = Infinity, fail }) {
    super({ highWaterMark, decodeStrings: false });
    this.failAt = failAt;
    this.fail = fail;
  }

  write(...args) {
    this.attempts++;
    this.wroteBeforeDrain ||= this.writableNeedDrain;
    return super.write(...args);
  }

  _write(piece, encoding, done) {
    this.reached++;
    if (this.reached === this.failAt) return this.fail(this, done);
    setImmediate(() => {
      this.written.push(piece);
      done();
    });
  }
}

const HIGH_WATER_MARKS = [1, MIB];

test("P-7.5 a failed write rejects and nothing is written after it", async (t) => {
  const data = exportExperiment(smallArchive(t));
  const pieces = [...exportPieces(data, { histories: true })];
  assert.ok(pieces.length > 5);
  for (const highWaterMark of HIGH_WATER_MARKS)
    for (const [name, fail] of Object.entries(FAILURES))
      for (let k = 1; k <= pieces.length; k++) {
        const stream = new Recorder({ highWaterMark, failAt: k, fail });
        await assert.rejects(writePieces(stream, pieces), INJECTED, `${name}, write ${k}`);
        await nextTurn();
        await nextTurn();
        assert.equal(stream.reached, k, `${name}, write ${k} was reached`);
        assert.equal(stream.attempts, k, `${name}, no write follows write ${k}`);
        assert.deepEqual(stream.written, pieces.slice(0, k - 1));
      }
});

test("P-7.5 without a failure every piece is flushed before it resolves", async (t) => {
  const data = exportExperiment(smallArchive(t));
  const pieces = [...exportPieces(data, { histories: true })];
  for (const highWaterMark of HIGH_WATER_MARKS) {
    const stream = new Recorder({ highWaterMark });
    await writePieces(stream, pieces);
    const text = stream.written.join("");
    assert.equal(text, pieces.join(""));
    assert.deepEqual(JSON.parse(text), data);
    assert.ok(text.endsWith("}\n"));
    assert.equal(stream.wroteBeforeDrain, false);
    assert.equal(stream.listenerCount("error"), 0);
  }
});

test("P-7.6 exportExperiment still returns the histories", (t) => {
  const data = exportExperiment(smallArchive(t));
  assert.equal(data.histories.length, 2);
  assert.equal(data.histories.flat().length, 5);
  assert.deepEqual(Object.keys(data), ["schema_version", "exported_at", "manifest", "runs", "calls", "observations", "histories", "diagnostics", "limitations"]);
});

test("P-7.7 the docs describe both exports", () => {
  const source = fs.readFileSync(DOCS, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const collapsed = (text) => text.replace(/\s+/g, " ");
  const section = (heading) => {
    const found = source.split(/^(?=## )/m).filter((part) => part.startsWith(`${heading}\n`));
    assert.equal(found.length, 1, heading);
    return collapsed(found[0]);
  };
  const compare = section("## Export and compare");
  assert.ok(compare.includes("A plain export leaves the revision histories out and says so in `histories_omitted`; `--histories` writes everything."));
  assert.ok(compare.includes("A full export can be larger than the longest string Node can hold, so read such a file in pieces."));
  assert.match(compare, /experiment\.mjs export \/\S+ --histories(?: > \/\S+)? ```/);
  assert.ok(section("## Recovery and version 2 export").includes("Export schema 2 keeps version 1 histories, which only an export with `--histories` writes"));
  assert.ok(!collapsed(source).includes("latest runs, revision histories with evidence references"));
  assert.ok(!collapsed(source).includes("Export schema 2 retains version 1 histories"));
});
