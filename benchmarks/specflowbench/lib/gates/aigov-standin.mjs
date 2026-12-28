// LOCAL STAND-IN for AIGov. Not the service: it keeps records in memory and applies the one rule the study needs,
// that a commit is promoted only on passing tests and an approval recorded in the run of that very commit.
export function createClient() {
  const runs = new Map();
  return {
    name: "aigov-STANDIN",
    async openRun({ task, commit }) { const id = `standin.${task}.${commit}`; if (!runs.has(id)) runs.set(id, { commit, records: [] }); return id; },
    async report(id, record) {
      const run = runs.get(id);
      if (record.commit !== run.commit) throw new Error(`run ${id} takes evidence about ${run.commit} only`);
      run.records.push(record);
    },
    async decide(id, { commit }) {
      const run = runs.get(id), reasons = [];
      if (!run || run.commit !== commit) return { allow: false, reasons: ["AIGov: no run for this commit"], calls: [] };
      const last = (type) => run.records.findLast((r) => r.type === type);
      if (!last("tests")?.passed) reasons.push(`AIGov: no passing test evidence for ${commit.slice(0, 10)}`);
      if (!last("review")?.approved) reasons.push(`AIGov: no approval recorded for ${commit.slice(0, 10)}`);
      return { allow: !reasons.length, reasons, calls: [] };
    },
  };
}
