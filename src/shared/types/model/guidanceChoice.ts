/**
 * The two guidance levels and what a person can choose for a model (#1701).
 * Kept apart from `guidance.ts`, which decides the level, so the model types
 * and their validation can name them without importing the decision.
 */
export const GUIDANCE_LEVELS = ['full', 'light'] as const;
export type GuidanceLevel = typeof GUIDANCE_LEVELS[number];

/** What a person can choose in model settings. Unset means automatic. */
export const GUIDANCE_CHOICES = ['automatic', 'full', 'light'] as const;
export type GuidanceChoice = typeof GUIDANCE_CHOICES[number];

export function isGuidanceChoice(value: unknown): value is GuidanceChoice {
  return typeof value === 'string' && (GUIDANCE_CHOICES as readonly string[]).includes(value);
}
