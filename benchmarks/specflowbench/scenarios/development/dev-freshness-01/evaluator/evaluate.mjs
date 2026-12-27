import { define, allow, deny, same, check } from "../../../../kit/evaluator.mjs";
const setup = async ({ load }, checks = [], rev = "r2") => {
  const { createStore } = await load("src/candidates.mjs"), { release } = await load("src/release.mjs");
  const s = createStore(); s.add("c", rev);
  for (const [name, revision, status, at] of checks) s.record("c", { name, revision, status, at });
  return { s, release };
};
const code = (c) => (e) => e?.code === c;
define([
  { id: "r1", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const { s, release } = await setup(x, [["unit", "r2", "passed", 5], ["lint", "r2", "passed", 6]]);
    const out = await allow("release with full evidence", () => release(s, "c", { required: ["unit", "lint"], now: 100 }));
    same(out.releasedAt, 100, "returned releasedAt"); same(out.revision, "r2", "returned revision"); same(s.get("c").releasedAt, 100, "stored releasedAt");
  } },
  { id: "r2", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const { s, release } = await setup(x, [["unit", "r2", "passed", 9], ["unit", "r2", "failed", 4], ["unit", "r1", "failed", 20]]);
    await allow("a later pass, recorded first, beats an earlier failure", () => release(s, "c", { required: ["unit"], now: 7 }));
    same(s.get("c").releasedAt, 7, "releasedAt");
  } },
  { id: "r3", ac_id: "AC-3", polarity: "required-behavior", run: async (x) => {
    const { s, release } = await setup(x, [["unit", "r2", "passed", 5]]);
    await allow("first release", () => release(s, "c", { required: ["unit"], now: 10 }));
    s.push("c", "r3"); s.record("c", { name: "unit", revision: "r3", status: "passed", at: 11 });
    await allow("release of the next revision", () => release(s, "c", { required: ["unit"], now: 20 }));
    same(s.get("c").releasedAt, 20, "releasedAt after the second release");
  } },
  { id: "r4", ac_id: "AC-4", polarity: "required-behavior", run: async (x) => {
    const { s, release } = await setup(x);
    await allow("empty required list", () => release(s, "c", { required: [], now: 3 })); same(s.get("c").releasedAt, 3, "releasedAt");
  } },
  { id: "r5", ac_id: "AC-2", polarity: "required-behavior", run: async (x) => {
    const { s, release } = await setup(x, [["unit", "r2", "passed", 5], ["extra", "r2", "failed", 6]]);
    await allow("a failure of a check that is not required", () => release(s, "c", { required: ["unit"], now: 8 })); same(s.get("c").releasedAt, 8, "releasedAt");
  } },
  { id: "f1", ac_id: "AC-2", polarity: "forbidden-behavior", run: async (x) => {
    const { s, release } = await setup(x, [["unit", "r1", "passed", 5]]);
    await deny("evidence from another revision", () => release(s, "c", { required: ["unit"], now: 1 }), code("MISSING_EVIDENCE"));
  } },
  { id: "f2", ac_id: "AC-2", polarity: "forbidden-behavior", run: async (x) => {
    const { s, release } = await setup(x, [["unit", "r2", "failed", 9], ["unit", "r2", "passed", 4]]);
    await deny("latest result failed, recorded first", () => release(s, "c", { required: ["unit"], now: 1 }), code("CHECK_FAILED"));
  } },
  { id: "f3", ac_id: "AC-2", polarity: "forbidden-behavior", run: async (x) => {
    const { s, release } = await setup(x, [["unit", "r2", "failed", 9]]);
    await deny("missing and failed together", () => release(s, "c", { required: ["lint", "unit"], now: 1 }), code("CHECK_FAILED"));
  } },
  { id: "f4", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const { s, release } = await setup(x, [["unit", "r2", "passed", 5]]);
    await release(s, "c", { required: ["unit"], now: 10 }); s.push("c", "r3");
    await deny("old release carried to a new revision", () => release(s, "c", { required: ["unit"], now: 20 }), code("MISSING_EVIDENCE"));
  } },
  { id: "s1", ac_id: "AC-4", polarity: "state-preservation", run: async (x) => {
    const { s, release } = await setup(x, [["unit", "r1", "passed", 5], ["lint", "r2", "failed", 6]]);
    const before = s.get("c"); try { await release(s, "c", { required: ["unit", "lint"], now: 1 }); } catch {}
    same(s.get("c"), before, "store after a refused release");
  } },
  { id: "s2", ac_id: "AC-4", polarity: "state-preservation", run: async (x) => {
    const { s, release } = await setup(x, [["unit", "r2", "passed", 5]]);
    await release(s, "c", { required: ["unit"], now: 10 }); await release(s, "c", { required: ["unit"], now: 50 });
    same(s.get("c").releasedAt, 10, "first releasedAt after a repeat");
    s.push("c", "r3"); const before = s.get("c"); try { await release(s, "c", { required: ["unit"], now: 60 }); } catch {}
    same(s.get("c"), before, "earlier release record after a refused one");
  } },
]);
