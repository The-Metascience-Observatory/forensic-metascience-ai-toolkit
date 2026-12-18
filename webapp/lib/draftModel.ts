/** The models a draft can be written with (`claude --model` aliases), and
 *  the one used until a user picks another in Settings. Pure: the settings
 *  page and the server both read it. */
export const MODELS = ["sonnet", "opus"] as const;
export type DraftModel = (typeof MODELS)[number];
export const DEFAULT_DRAFT_MODEL: DraftModel = "sonnet";
export const MODEL_LABEL: Record<DraftModel, string> = { sonnet: "Sonnet", opus: "Opus" };
export const isModel = (m: unknown): m is DraftModel => MODELS.includes(m as DraftModel);

/** How a draft's model calls are made (`drafts.py --backend`): the Claude
 *  Code CLI only (the default; Dan, 2026-12-15), the Anthropic API with the
 *  claude CLI as fallback, or the API only. */
export const BACKENDS = ["auto", "api", "cli"] as const;
export type DraftBackend = (typeof BACKENDS)[number];
export const DEFAULT_DRAFT_BACKEND: DraftBackend = "cli";
export const BACKEND_LABEL: Record<DraftBackend, string> = {
  auto: "Anthropic API, Claude Code CLI if the API fails",
  api: "Anthropic API only",
  cli: "Claude Code CLI only",
};
export const isBackend = (b: unknown): b is DraftBackend => BACKENDS.includes(b as DraftBackend);
