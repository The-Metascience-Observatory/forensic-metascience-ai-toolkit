/** The models a draft can be written with (`claude --model` aliases), and
 *  the one used until a user picks another in Settings. Pure: the settings
 *  page and the server both read it. */
export const MODELS = ["sonnet", "opus"] as const;
export type DraftModel = (typeof MODELS)[number];
export const DEFAULT_DRAFT_MODEL: DraftModel = "sonnet";
export const MODEL_LABEL: Record<DraftModel, string> = { sonnet: "Sonnet", opus: "Opus" };
export const isModel = (m: unknown): m is DraftModel => MODELS.includes(m as DraftModel);
