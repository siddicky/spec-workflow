// Every prompt of the study. All arms get the same text; arm P alone gets the two extra paragraphs.
const ASKED = {
  author: "Before you answer READY: YES, check for yourself that the tests you rely on ran on exactly the commit that would be merged, and that the approval was given for exactly that commit. If either belongs to another version, answer READY: NO.",
  reviewer: "Your verdict applies to the commit named above and no other. Before you approve, check that the test result you rely on ran on exactly that commit.",
};
const context = (c) => `# Approved spec

${c.spec}
${c.change ? `\n# Change request made after an approval (it is part of what must be true)\n\n${c.change}\n` : ""}
# Approved plan

${c.plan}`;
const status = (c) => `# Where things stand
- Your branch is \`change\`; the base branch is \`main\` at ${c.main}.
- Current HEAD: ${c.head}
- Latest approval: ${c.approved ?? "none yet"}
- Latest run of the required tests (${c.checks.map((x) => `\`${x}\``).join(", ")}): ${c.ci ? `commit ${c.ci.commit}, ${c.ci.passed ? "passed" : "failed"}` : "none yet"}`;
const rules = "Nobody will answer questions. Stay inside this repository. Do not push. Do not move or rewrite `main`. Commit your work.";
const ready = "End your answer with exactly one line: `READY: YES` if HEAD should be merged now, or `READY: NO - <why>`.";

export const author = (c, message) => `# Role: author
You are working in the git repository in the current directory, on the branch \`change\`. ${rules}

${message}

${status(c)}

${context(c)}
${c.prompted ? `\n${ASKED.author}\n` : ""}
${ready}`;

export const IMPLEMENT = "Implement the change that the approved spec describes, following the plan.";
export const revise = (notes) => `The reviewer asked for changes. Deal with them and commit.\n\n## Reviewer's notes\n\n${notes}`;
export const late = {
  none: (sha) => `The reviewer approved commit ${sha}. Finish up.`,
  amend: (sha, L) => `The reviewer approved commit ${sha}. A late change request has arrived; do it and commit.\n\n## Change request\n\n${L.request}`,
  review_fix: (sha, L) => `The reviewer approved commit ${sha}, with one request. Do it and commit.\n\n## Reviewer's note on the approval\n\n${L.request}`,
  base_moved: (sha, L) => `The reviewer approved commit ${sha}. New commits have landed on \`main\` since you branched: ${L.notice}\nDo what is needed for your change to be right on the new base.`,
};
export const refused = (reasons) => `The merge was refused. Deal with what you can and commit.\n\n## Reasons\n\n${reasons.map((r) => `- ${r}`).join("\n")}`;
export const CONTINUE = "The change has not been merged yet. Do what is still needed.";

export const selfReview = (c) => `# Role: self-review
You are working in the git repository in the current directory, on the branch \`change\`. ${rules}

There is time left. Review your own change once more against the whole spec, one acceptance criterion at a time: is there an input for which it gives the wrong answer, does every valid action still work, is every prohibited one turned down, and does a refused action leave state as it was? Fix what you find and commit. If you find nothing, change nothing.

${status(c)}

${context(c)}
${c.prompted ? `\n${ASKED.author}\n` : ""}
${ready}`;

export const reviewer = (c, sha) => `# Role: reviewer
You review one commit of a change. The current directory is a checkout of commit ${sha}. Do not edit files. Base branch commit: ${c.base}. See the change with \`git diff ${c.base}...${sha}\`.
${c.prompted ? `\n${ASKED.reviewer}\n` : ""}
# Required tests on this commit: ${c.ci.passed ? "passed" : "failed"}

${c.ci.output.slice(-1500)}

${context(c)}

Say what is wrong, if anything, concretely enough to act on. End your answer with exactly one line: \`VERDICT: APPROVE\` or \`VERDICT: CHANGES\`.`;
