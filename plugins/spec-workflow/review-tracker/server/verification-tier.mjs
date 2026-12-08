import MarkdownIt from "markdown-it";

export const VERIFICATION_TIER_POLICY = "verification-v1";

export function verificationTier({ checks, runtimeClaims, reproductions, approvedRuntime }) {
  const host = checks.map(({ ac, cmd, check_kind }) => ({ ac: ac ?? null, cmd, kind: check_kind ?? null }));
  const runtime = [...new Set(runtimeClaims)].sort();
  const independent = [...new Set(reproductions)].sort();
  const behavioral = host.some((row) => ["behavioral_test", "regression_check"].includes(row.kind));
  let tier = "static";
  let reason = host.length ? "host static checks" : "no local check declared for this assignment";
  if (behavioral || independent.length) {
    tier = "behavioral";
    reason = independent.length ? "reviewer reproduction must execute" : "plan declares a behavioral or regression check";
  }
  if (approvedRuntime && (runtime.length || independent.length)) {
    tier = "runtime";
    reason = independent.length ? "approved environment and independent reproduction evidence required" : "approved environment evidence required";
  }
  return { policy: VERIFICATION_TIER_POLICY, tier, reason, host, runtime, reproductions: independent };
}

export function adaptiveReviewReason({ final, wave, boundary, conflicts, unresolvedReproduction, replan, protectedChange }) {
  if (final) return "final completion boundary";
  if (conflicts) return "merge had conflicts";
  if (protectedChange) return "wave has an approved protected-path edit";
  if (unresolvedReproduction) return "review left unresolved executable evidence";
  if (replan) return "review streak reached the replan threshold";
  if (wave % boundary === 0) return "predefined integration boundary";
  return null;
}

const profileRequirements = {
  feature: ["behavior"],
  "bug-fix": ["failing-before", "passing-after"],
  refactor: ["behavioral-baseline", "behavior-after"],
  performance: ["workload", "measurement-baseline", "repeat-measurement", "error-accounting"],
  "visual-parity": ["frozen-reference", "independent-comparison"],
};

export function engineeringProfile(text, acs) {
  const tokens = new MarkdownIt().parse(text, {});
  const headings = tokens.flatMap((token, index) => token.type === "heading_open" && token.level === 0 && token.tag === "h2"
    ? [{ text: tokens[index + 1]?.content?.trim().toLowerCase(), line: token.map[0] }] : []);
  const index = headings.findIndex(({ text }) => text === "verification profile");
  if (index < 0) return { profile: null, problems: [] };
  if (headings.slice(index + 1).some(({ text }) => text === "verification profile"))
    return { profile: null, problems: ["Only one Verification profile section is allowed"] };
  const section = text.split(/\r?\n/).slice(headings[index].line + 1, headings[index + 1]?.line).join("\n");
  return parseProfile(section, acs);
}

function parseProfile(section, acs) {
  const name = /^[ \t]*Profile:[ \t]*([a-z-]+)[ \t]*$/mi.exec(section)?.[1]?.toLowerCase();
  if (!Object.hasOwn(profileRequirements, name)) return { profile: null, problems: ["Verification profile must name feature, bug-fix, refactor, performance, or visual-parity"] };
  const ids = new Set(acs.map((row) => row.ac));
  const claims = {};
  const problems = [];
  for (const key of profileRequirements[name]) {
    const matches = [...section.matchAll(new RegExp(`^[ \t]*-[ \\t]+${key}:[ \\t]*(AC-\\d+)[ \\t]*$`, "gmi"))];
    if (matches.length !== 1 || !ids.has(matches[0]?.[1]?.toUpperCase()))
      problems.push(`Verification profile ${name} needs one ${key} entry naming an AC in the trace table`);
    else claims[key] = matches[0][1].toUpperCase();
  }
  return { profile: { policy: "engineering-verification-v1", name, claims }, problems };
}

export function engineeringProfiles(text, acs, tasks) {
  const whole = engineeringProfile(text, acs);
  const tasksById = {};
  const problems = [...whole.problems];
  for (const task of tasks) {
    const step = task.names_text ?? task.step_text ?? "";
    const declarations = [...step.matchAll(/^[ \t]*Verification profile:[ \t]*([^\n\r]*)$/gmi)];
    if (!declarations.length) continue;
    if (declarations.length > 1) {
      problems.push(`${task.id}: Only one Verification profile is allowed per step`);
      continue;
    }
    const relevant = acs.filter((row) => task.ac_refs?.includes(row.ac));
    const scoped = parseProfile(step.replace(declarations[0][0], `Profile: ${declarations[0][1].trim()}`), relevant);
    if (scoped.profile) tasksById[task.id] = scoped.profile;
    problems.push(...scoped.problems.map((reason) => `${task.id}: ${reason}`));
  }
  return { ...whole, tasksById, problems };
}
