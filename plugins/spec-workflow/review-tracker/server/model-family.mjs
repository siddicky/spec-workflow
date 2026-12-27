const FAMILY = /^(?:[a-z0-9-]+\.)*(claude|gpt|gemini|grok|muse)-/i;

/**
 * The family that the name of a model belongs to: `claude`, `gpt`, `gemini`, `grok` or `muse`. A provider before the name, as in
 * `anthropic/claude-opus-5-6` or `us.anthropic.claude-opus-5-6`, is not read. Null for every other name and for what is no text.
 */
export function familyOf(model) {
  if (typeof model !== "string") return null;
  return FAMILY.exec(model.split("/").at(-1))?.[1].toLowerCase() ?? null;
}
