/**
 * A step's frozen prompt follows its model and guidance level (#1701).
 *
 * Rebuilt when the step's model changes (its provider cache is cold then
 * anyway) or its level drops from Light to Full; a Light upgrade waits for
 * the next chat or Persona Activity, and a prompt frozen before guidance
 * levels existed is kept and counts as Full.
 */
import { clearFrozenSystemPrompts, resolveFrozenStepPrompt, savedGuidanceIsLight } from '@/backend/execution/flow/systemPromptFreeze';

const NODE = 'step';
const fresh = (content: string, modelId = 'opus', level: 'full' | 'light' = 'full') => ({ content, modelId, level });

describe('resolveFrozenStepPrompt (#1701)', () => {
  it('freezes the first render with its model and level', () => {
    const first = resolveFrozenStepPrompt(NODE, fresh('SYS v1'), {});
    expect(first).toMatchObject({ content: 'SYS v1', frozeNow: true, level: 'full' });
    expect(first.frozenSystemPrompts).toEqual({ [NODE]: 'SYS v1' });
    expect(first.frozenSystemPromptGuidance).toEqual({ [NODE]: { modelId: 'opus', level: 'full' } });
  });

  it('keeps the frozen prompt byte for byte while model and level hold', () => {
    const state = { frozenSystemPrompts: { [NODE]: 'SYS v1' }, frozenSystemPromptGuidance: { [NODE]: { modelId: 'opus', level: 'full' as const } } };
    const again = resolveFrozenStepPrompt(NODE, fresh('SYS v2 (a pill changed)'), state);
    expect(again).toMatchObject({ content: 'SYS v1', frozeNow: false, level: 'full' });
    expect(again.frozenSystemPrompts).toBe(state.frozenSystemPrompts);
  });

  it('rebuilds when the step\'s model changes', () => {
    const state = { frozenSystemPrompts: { [NODE]: 'SYS for opus' }, frozenSystemPromptGuidance: { [NODE]: { modelId: 'opus', level: 'full' as const } } };
    const changed = resolveFrozenStepPrompt(NODE, fresh('SYS for sonnet', 'sonnet'), state);
    expect(changed).toMatchObject({ content: 'SYS for sonnet', frozeNow: true });
    expect(changed.frozenSystemPromptGuidance[NODE]).toEqual({ modelId: 'sonnet', level: 'full' });
  });

  it('rebuilds when the level drops from Light to Full, and waits with an upgrade to Light', () => {
    const light = { frozenSystemPrompts: { [NODE]: 'LIGHT' }, frozenSystemPromptGuidance: { [NODE]: { modelId: 'opus', level: 'light' as const } } };
    expect(resolveFrozenStepPrompt(NODE, fresh('FULL'), light)).toMatchObject({ content: 'FULL', frozeNow: true, level: 'full' });

    const full = { frozenSystemPrompts: { [NODE]: 'FULL' }, frozenSystemPromptGuidance: { [NODE]: { modelId: 'opus', level: 'full' as const } } };
    const upgrade = resolveFrozenStepPrompt(NODE, fresh('LIGHT', 'opus', 'light'), full);
    expect(upgrade).toMatchObject({ content: 'FULL', frozeNow: false, level: 'full' });
    expect(upgrade.frozenSystemPromptGuidance[NODE]).toEqual({ modelId: 'opus', level: 'full' });
  });

  it('keeps a prompt frozen before guidance levels, counts it as Full and tracks its model from then on', () => {
    const legacy = { frozenSystemPrompts: { [NODE]: 'OLD' } };
    const kept = resolveFrozenStepPrompt(NODE, fresh('NEW', 'opus', 'light'), legacy);
    expect(kept).toMatchObject({ content: 'OLD', frozeNow: false, level: 'full' });
    expect(kept.frozenSystemPromptGuidance).toEqual({ [NODE]: { modelId: 'opus', level: 'full' } });
    expect(resolveFrozenStepPrompt(NODE, fresh('NEW', 'sonnet'), kept)).toMatchObject({ content: 'NEW', frozeNow: true });
  });

  it('leaves other steps alone', () => {
    const state = {
      frozenSystemPrompts: { a: 'A', b: 'B' },
      frozenSystemPromptGuidance: { a: { modelId: 'opus', level: 'full' as const }, b: { modelId: 'opus', level: 'full' as const } },
    };
    const next = resolveFrozenStepPrompt('a', fresh('A2', 'sonnet'), state);
    expect(next.frozenSystemPrompts).toEqual({ a: 'A2', b: 'B' });
    expect(next.frozenSystemPromptGuidance.b).toEqual({ modelId: 'opus', level: 'full' });
  });

  it('forgets prompts and levels together', () => {
    const state = { frozenSystemPrompts: { a: 'A' }, frozenSystemPromptGuidance: { a: { modelId: 'opus', level: 'full' as const } } };
    clearFrozenSystemPrompts(state);
    expect(state).toEqual({ frozenSystemPrompts: undefined, frozenSystemPromptGuidance: undefined });
  });

  it('calls a conversation Light only when it has steps and every one saved Light', () => {
    const light = { modelId: 'opus', level: 'light' as const };
    expect(savedGuidanceIsLight({})).toBe(false);
    expect(savedGuidanceIsLight({ frozenSystemPromptGuidance: { a: light, b: light } })).toBe(true);
    expect(savedGuidanceIsLight({ frozenSystemPromptGuidance: { a: light, b: { modelId: 'qwen', level: 'full' } } })).toBe(false);
  });
});
