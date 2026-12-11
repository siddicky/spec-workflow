import { effortError } from "./prompts.mjs";

const providers = {
  codex: ["CODEX_COMPANION_MODEL", "gpt-6.2-sol"],
  claude: ["CLAUDE_COMPANION_MODEL", "claude-sonnet-5-5"],
  muse: ["MUSE_COMPANION_MODEL", "muse-wonder-1.0"],
  grok: ["GROK_COMPANION_MODEL", "grok-4.7-build-fast"],
  agy: ["AGY_COMPANION_MODEL", "gemini-4-neon-medium"],
};
const stageDefaults = {
  build: {},
  plan: { claude: "claude-opus-5-5", agy: "gemini-4-neon-high" },
  "pr-review": {},
  "deep-dive": {},
};

// A build's model for a provider: an env value that is exactly "" means the companion CLI's own default (null, so the
// executor launch carries no --model); unset or whitespace-only means the fallback.
function buildModel(env, key, fallback) {
  return env[key] === "" ? null : env[key]?.trim() || fallback;
}

export function modelDefaults(env = process.env) {
  return Object.fromEntries(Object.entries(providers).map(([provider, [key, fallback]]) => [provider, buildModel(env, key, fallback)]));
}

export function resolveModelConfig(stage, provider, overrides = {}, env = process.env) {
  if (!Object.hasOwn(providers, provider)) throw new Error(`unknown provider ${provider}`);
  if (!Object.hasOwn(stageDefaults, stage)) throw new Error(`unknown model stage ${stage}`);
  const [key, fallback] = providers[provider];
  // only the build stage may resolve to null (the CLI default); the other stages feed create_run lanes, which need an id
  const model = overrides.model ?? (stage === "build"
    ? buildModel(env, key, stageDefaults[stage][provider] || fallback)
    : env[key]?.trim() || stageDefaults[stage][provider] || fallback);
  if (!(stage === "build" && model === null) && (typeof model !== "string" || !/^[a-z0-9_.:/-]{1,100}$/i.test(model)))
    throw new Error(`invalid ${provider} model id`);
  const effort = overrides.effort ?? (stage === "build" ? null : "high");
  if (effort !== null && effortError(provider, effort)) throw new Error(effortError(provider, effort));
  return { policy: "model-config-v1", provider, model, effort };
}
