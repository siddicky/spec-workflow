// What credits a property seed run of the ordinary suite (S01 step 8, ordinary-suite.sh). A run's TAP pass count is never enough: a property
// file whose tests register no bodies still reports `pass 1` for the file, and the seed preload still reports the seed. A seed run is credited
// only when
//   - the suite's own process printed a `S01-PBT-RECEIPTS` line (the driver's preload prints, at exit, every receipt runProperty recorded:
//     name, kind, seed, evaluated, failed),
//   - it holds at least one runProperty receipt of kind "property", each with the requested seed and an evaluated count above 0,
//   - each such property has its named test line in the TAP: `ok N - <title>` (a known-issue property prints `not ok ... # TODO`, which is a
//     test that ran and failed with its counterexample, and counts), the title being the property's name or ending with it, and
//   - the suite's own `guard: executed-count` test is a named `ok` line (every declared test reached its last statement).
// A property DECLARED by the suite (named in its source, never learned from the receipts it printed) must have all of the above: a receipt
// dropped while its named ok line stays is refused, so a run that evaluated fewer properties than the suite declares is never credited.
// The credited case count is the sum of the evaluated counts of the property receipts.
export const RECEIPTS_TAG = "S01-PBT-RECEIPTS";
export const GUARD_TITLE = "guard: executed-count";

// the receipts line(s) of a run's log: `# S01-PBT-RECEIPTS {"suite":"x.test.mjs","receipts":[...]}` (the child's stdout line, TAP-commented)
export function receiptLines(log) {
  const out = [];
  for (const m of String(log ?? "").matchAll(new RegExp(`^# ${RECEIPTS_TAG} (\\{.*\\})$`, "gm"))) {
    try { const o = JSON.parse(m[1]); if (o && typeof o === "object" && Array.isArray(o.receipts)) out.push(o); } catch { /* not a receipts line */ }
  }
  return out;
}
// the top-level test lines of a TAP report: [{ ok, title, directive }]
export function topLevelTests(log) {
  const out = [];
  for (const line of String(log ?? "").split("\n")) {
    const m = /^(not )?ok \d+ - (.*)$/.exec(line);
    if (!m) continue;
    const d = / # (TODO|SKIP)\b/.exec(m[2]);
    out.push({ ok: !m[1], title: d ? m[2].slice(0, d.index) : m[2], directive: d ? d[1] : null });
  }
  return out;
}

// The property names a suite source declares: `property("P-6.1", "P1", ...)` (the name is the second argument; the receipt and the TAP title
// end with it), `property(T.one, ...)` and a direct `runProperty(T.two, ...)` (the title is the value of the key in the suite's own
// `const T = {...}` table).
export function declaredPropertiesOf(source) {
  const src = String(source ?? "");
  const titles = new Map();
  const table = /^const T = \{\n([\s\S]*?)\n\};/m.exec(src);
  if (table) for (const m of table[1].matchAll(/^\s*(\w+):\s*("(?:[^"\\]|\\.)*"),?$/gm)) titles.set(m[1], JSON.parse(m[2]));
  const out = [];
  for (const m of src.matchAll(/^\s*(?:property|runProperty)\(\s*(?:"P-\d+\.\d+"\s*,\s*("(?:[^"\\]|\\.)*")|T\.(\w+)\s*,)/gm)) {
    const name = m[1] ? JSON.parse(m[1]) : titles.get(m[2]);
    if (typeof name === "string" && !out.includes(name)) out.push(name);
  }
  return out;
}

// { problems, cases, receipts } for the log of a property run of `suite` (the test file's name) at `seed`. `declaredProperties` is the list of
// property names the suite declares (declaredPropertiesOf of its source); each needs its own receipt and named test line.
export function propertyRunProblems({ log, suite, seed, declaredProperties }) {
  const problems = [];
  const lines = receiptLines(log).filter((o) => o.suite === suite);
  if (lines.length === 0) problems.push(`the suite's own process printed no ${RECEIPTS_TAG} line, so no runProperty receipt is known (${suite})`);
  const receipts = lines.flatMap((o) => o.receipts);
  const props = receipts.filter((r) => r && r.kind === "property");
  if (lines.length > 0 && props.length === 0) problems.push(`no runProperty receipt of a property under test: nothing was evaluated (${suite})`);
  const tests = topLevelTests(log);
  if (declaredProperties !== undefined) {
    if (!Array.isArray(declaredProperties) || declaredProperties.length === 0) problems.push(`the suite declares no property, so nothing can be credited (${suite})`);
    else {
      for (const name of declaredProperties) {
        const mine = props.filter((r) => r.name === name);
        if (!mine.some((r) => r.seed === seed && Number.isInteger(r.evaluated) && r.evaluated > 0)) problems.push(`declared property ${name} has no runProperty receipt at seed ${seed} with an evaluated count above 0`);
        if (!tests.some((x) => x.title === name || x.title.endsWith(` ${name}`))) problems.push(`declared property ${name} has no named test line in the TAP`);
      }
    }
  }
  for (const r of props) {
    if (!Number.isInteger(r.evaluated) || r.evaluated < 1) problems.push(`property ${r.name} evaluated ${JSON.stringify(r.evaluated)} cases, at least 1 is required`);
    if (r.seed !== seed) problems.push(`property ${r.name} ran at seed ${JSON.stringify(r.seed)}, ${seed} was requested`);
    const line = tests.find((x) => typeof r.name === "string" && (x.title === r.name || x.title.endsWith(` ${r.name}`)));
    if (!line) problems.push(`property ${r.name} has no named test line in the TAP`);
    else if (line.directive === "SKIP") problems.push(`the test of property ${r.name} was skipped`);
    else if (!line.ok && line.directive !== "TODO") problems.push(`the test of property ${r.name} did not pass`);
  }
  if (!tests.some((x) => x.ok && x.directive === null && x.title === GUARD_TITLE)) problems.push(`the suite's declared tests did not complete: no \`ok\` line for ${JSON.stringify(GUARD_TITLE)}`);
  const cases = props.reduce((n, r) => n + (Number.isInteger(r.evaluated) && r.evaluated > 0 ? r.evaluated : 0), 0);
  return { problems, cases, receipts: props.map(({ name, seed: s, evaluated, failed }) => ({ name, seed: s, evaluated, failed })) };
}
