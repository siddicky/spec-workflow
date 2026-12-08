const policies = {
  off: {},
  "vendor-v1": {
    codex: "Run the declared checks in the worktree. In the hand-in, name any failed or skipped check and give the observed output that explains its status.",
    claude: "Keep the investigation notes brief. In the hand-in, map each changed behavior to its executed check and state what the check observed.",
  },
};

export function guidancePolicy(name = "off") {
  if (!Object.hasOwn(policies, name)) throw new Error("executor_guidance must be off or vendor-v1");
  return name;
}

export function launchConfiguration({ vendor, model, effort, advisor = null, guidance = "off" }) {
  const text = policies[guidancePolicy(guidance)][vendor] ?? null;
  return { vendor, model: model ?? null, effort: effort ?? null, advisor,
    model_source: model ? "explicit" : "companion_default", guidance: text ? guidance : "off" };
}

export function guidanceText(effective) {
  return policies[effective.guidance]?.[effective.vendor] ?? "";
}
