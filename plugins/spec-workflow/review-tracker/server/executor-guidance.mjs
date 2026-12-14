import { guidanceProfileFor } from "./model-config.mjs";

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
  const text = guidance === "model-v1" ? guidanceProfileFor(vendor, model) : policies[guidance][vendor];
  return {
    vendor,
    model: model ?? null,
    effort: effort ?? null,
    advisor,
    model_source: model ? "explicit" : "companion_default",
    guidance: text ? guidance : "off",
  };
}

export function guidanceText(effective) {
  if (effective.guidance === "model-v1") return guidanceProfileFor(effective.vendor, effective.model);
  return policies[effective.guidance]?.[effective.vendor] ?? "";
}
