/**
 * Which Claude and OpenAI models take an Effort control and think on their own,
 * matched by family and version. A newer version of a family keeps the controls
 * of the version before it, so claude-sonnet-5 or claude-opus-6 do not lose
 * Effort until a FLUJO release lists them by name (#1701).
 */

type ClaudeFamily = 'opus' | 'sonnet' | 'haiku' | 'fable' | 'mythos';
type Version = readonly [major: number, minor: number];

/**
 * `claude-opus-4-6`, `claude-sonnet-4.6`, `anthropic/claude-opus-5.5` and
 * `claude-opus-5-5-20261001`. A dated snapshot such as `claude-opus-4-20250514`
 * is version 4: an eight-digit date is never read as a minor version.
 */
const CLAUDE_NAME = /claude-(opus|sonnet|haiku|fable|mythos)-(\d{1,2})(?:[.-](\d{1,2})(?!\d))?(?!\d)/i;
/** Claude Code's aliases always name the newest model of their family. */
const CLAUDE_CODE_ALIAS = /^(opus|sonnet|haiku|fable)(?:\[1m\])?$/i;

/** The first version of each family that takes `output_config.effort` on API version 2026-10-21. */
const EFFORT_FROM: Readonly<Record<ClaudeFamily, Version>> = {
  opus: [4, 6], sonnet: [4, 6], haiku: [5, 0], fable: [5, 0], mythos: [5, 0],
};

/**
 * The first version of each family whose only thinking mode is adaptive and
 * that refuses sampling fields, so it has no Creativity control.
 */
const ADAPTIVE_FROM: Readonly<Record<ClaudeFamily, Version>> = {
  opus: [4, 7], sonnet: [5, 0], haiku: [5, 0], fable: [5, 0], mythos: [5, 0],
};

function claudeVersion(name: string): { family: ClaudeFamily; version: Version } | 'newest' | undefined {
  const trimmed = name.trim();
  if (CLAUDE_CODE_ALIAS.test(trimmed)) return 'newest';
  const match = CLAUDE_NAME.exec(trimmed);
  if (!match) return undefined;
  return { family: match[1].toLowerCase() as ClaudeFamily, version: [Number(match[2]), Number(match[3] ?? 0)] };
}

function atLeast(version: Version, from: Version): boolean {
  return version[0] > from[0] || (version[0] === from[0] && version[1] >= from[1]);
}

function claudeFrom(name: string, table: Readonly<Record<ClaudeFamily, Version>>): boolean {
  const parsed = claudeVersion(name);
  if (parsed === 'newest') return true;
  return parsed !== undefined && atLeast(parsed.version, table[parsed.family]);
}

/** True for a Claude model that takes the Effort control (`output_config.effort`). */
export function claudeTakesEffort(name: string): boolean {
  return claudeFrom(name, EFFORT_FROM);
}

/** True for a Claude model that only thinks adaptively and refuses sampling fields. */
export function claudeThinksAdaptively(name: string): boolean {
  return claudeFrom(name, ADAPTIVE_FROM);
}

/**
 * OpenAI's reasoning models: the o-series and GPT-5 onwards (`gpt-6`,
 * `openai/gpt-6-luna`, `gpt-5.5`). They take reasoning effort, count reasoning
 * inside the output cap and refuse a temperature. Azure's `gpt-35-turbo` is not one.
 */
const OPENAI_REASONING_NAME = /(?:^|[/_-])(?:o[1-9]|gpt-(?:[5-9]|[12]\d))(?:[./_-]|$)/i;

export function isOpenAiReasoningModel(name: string): boolean {
  return OPENAI_REASONING_NAME.test(name.trim());
}
