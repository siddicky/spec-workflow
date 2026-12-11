const modelProfiles = {
  "codex/gpt-6.2-sol": "Report the before result, the after result, and the unverified behavior as three separate lines. State exact exit codes when available. Treat a skipped phase as unverified.",
  "claude/claude-sonnet-5-5": "Tie every verification claim to an observed result. Give before, after, and an explicit coverage limitation. Use exact exit codes when available.",
  "agy/gemini-4-neon-medium": "Tie every verification claim to an observed result. Give before, after, and an explicit coverage limitation. Use exact exit codes when available.",
};

const policies = {
  off: {},
  "model-v1": {},
  "vendor-v1": {
    codex: "Run the declared checks in the worktree. In the hand-in, name any failed or skipped check and give the observed output that explains its status.",
    claude: "Keep the investigation notes brief. In the hand-in, map each changed behavior to its executed check and state what the check observed.",
    agy: "Run the declared checks in the worktree. In the hand-in, map each changed behavior to its executed check and state what the check observed.",
  },
};

export function guidancePolicy(name = "off") {
  if (!Object.hasOwn(policies, name)) throw new Error("executor_guidance must be off, vendor-v1, or model-v1");
  return name;
}

export function launchConfiguration({ vendor, model, effort, advisor = null, guidance = "off" }) {
  guidancePolicy(guidance);
  const text = guidance === "model-v1" ? modelProfiles[`${vendor}/${model}`] : policies[guidance][vendor];
  return { vendor, model: model ?? null, effort: effort ?? null, advisor,
    model_source: model ? "explicit" : "companion_default", guidance: text ? guidance : "off" };
}

export function guidanceText(effective) {
  if (effective.guidance === "model-v1") return modelProfiles[`${effective.vendor}/${effective.model}`] ?? "";
  return policies[effective.guidance]?.[effective.vendor] ?? "";
}
