/**
 * System-prompt freeze helpers (issue #249).
 *
 * The system prompt is FROZEN per (conversation, node) on first render so it
 * forms a byte-stable provider cache prefix (mirrors the #89 tool-block freeze).
 * A later render that differs — e.g. a `${resource:}` / `${kv:}` pill changed,
 * or a date rolled over — does not change the frozen prompt and adds nothing to
 * the conversation (issue #1333 removed the synthetic `[System update]`
 * messages). Live values belong in tools, such as FLUJO MCP's conversation
 * tools; steps that must see a fresh prompt every turn use the `per-turn`
 * policy instead. Compaction keeps the frozen prompt; it is rebuilt only when
 * the step's model changes or its guidance level drops to Full (#1701).
 *
 * The freeze decision is a PURE function so it can be unit-tested in isolation
 * from the heavily-mocked `ProcessNode.prep()`; the caller persists the
 * returned frozen map.
 */
import type { GuidanceLevel } from '@/shared/types/model/guidanceChoice';

/** Outcome of the pure freeze decision. */
export interface FreezeDecision {
  /** The system-prompt content that must be sent on the wire this turn. */
  content: string;
  /** The frozen map AFTER this decision (new object; assign back to state). */
  frozenSystemPrompts: Record<string, string>;
  /** True when this render froze the prompt for the first time on this node. */
  frozeNow: boolean;
}

/**
 * Decide the system-prompt content for this turn given the freshly-rendered
 * prompt and the conversation's frozen-prompt map. PURE — returns the new frozen
 * map; the caller mutates state.
 *
 * - First render on this node: freeze `fresh` and use it.
 * - Later renders: reuse the frozen string byte-for-byte, whatever `fresh` is.
 */
export function resolveFrozenSystemPrompt(
  nodeId: string,
  fresh: string,
  frozenSystemPrompts: Record<string, string> | undefined
): FreezeDecision {
  const current = frozenSystemPrompts ?? {};
  const frozen = current[nodeId];

  if (frozen === undefined) {
    return {
      content: fresh,
      frozenSystemPrompts: { ...current, [nodeId]: fresh },
      frozeNow: true,
    };
  }

  return { content: frozen, frozenSystemPrompts: current, frozeNow: false };
}

/** The model and guidance level a step's frozen prompt was built for (#1701). */
export interface FrozenPromptGuidance {
  modelId: string;
  level: GuidanceLevel;
}

export interface StepFreezeDecision extends FreezeDecision {
  frozenSystemPromptGuidance: Record<string, FrozenPromptGuidance>;
  /** The level of the prompt sent this turn. */
  level: GuidanceLevel;
}

/**
 * The freeze decision for a step whose prompt depends on its model and
 * guidance level. The frozen prompt is rebuilt when the step's model changed
 * (its provider cache is cold then anyway) or when its level dropped from
 * Light to Full, so Full is never withheld. A Light upgrade waits for the next
 * chat or Persona Activity, so no update empties every cache at once. A prompt
 * frozen before guidance levels existed is kept and counts as Full; from then
 * on its model is tracked.
 */
export function resolveFrozenStepPrompt(
  nodeId: string,
  fresh: { content: string; modelId: string; level: GuidanceLevel },
  state: { frozenSystemPrompts?: Record<string, string>; frozenSystemPromptGuidance?: Record<string, FrozenPromptGuidance> },
): StepFreezeDecision {
  const prompts = state.frozenSystemPrompts ?? {};
  const guidance = state.frozenSystemPromptGuidance ?? {};
  const saved = guidance[nodeId];
  const rebuild = saved !== undefined && (saved.modelId !== fresh.modelId || (saved.level === 'light' && fresh.level === 'full'));
  const { [nodeId]: _dropped, ...kept } = prompts;
  const decision = resolveFrozenSystemPrompt(nodeId, fresh.content, rebuild ? kept : prompts);
  const level = decision.frozeNow ? fresh.level : saved?.level ?? 'full';
  return {
    ...decision,
    frozenSystemPromptGuidance: { ...guidance, [nodeId]: { modelId: fresh.modelId, level } },
    level,
  };
}

/** Forget every step's frozen prompt and the level it was built with, so the next turn builds them anew. */
export function clearFrozenSystemPrompts(state: { frozenSystemPrompts?: Record<string, string>; frozenSystemPromptGuidance?: Record<string, FrozenPromptGuidance> }): void {
  state.frozenSystemPrompts = undefined;
  state.frozenSystemPromptGuidance = undefined;
}

/** True when the conversation has steps and every one saved its instructions at Light guidance. */
export function savedGuidanceIsLight(state: { frozenSystemPromptGuidance?: Record<string, FrozenPromptGuidance> }): boolean {
  const levels = Object.values(state.frozenSystemPromptGuidance ?? {});
  return levels.length > 0 && levels.every((saved) => saved.level === 'light');
}
