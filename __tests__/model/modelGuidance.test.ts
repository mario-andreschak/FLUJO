import type { Model } from '@/shared/types/model';
import { resolveModelGuidance, smallModelNamePart } from '@/shared/types/model/guidance';
import type { GuidanceEvidenceRow } from '@/shared/types/model/guidanceEvidence';

const model = (fields: Partial<Model> & Pick<Model, 'name'>): Model => ({ id: fields.name, ApiKey: '', ...fields } as Model);

const run = {
  date: '2026-12-12', commit: 'abc1234', lightPassRate: 0.95, fullPassRate: 0.94,
  lightMinusFull: [-0.02, 0.04], wobble: [-0.03, 0.03], crashRounds: [20, 20], costPerPassedCase: { light: 0.01, full: 0.012 },
} as const;
const opusRow: GuidanceEvidenceRow = {
  family: 'claude-opus', version: [5, 5], routeGroup: 'direct', lowestEffort: 'medium', measuredWithoutEffort: true, covers: [], run,
};
const solCodexRow: GuidanceEvidenceRow = {
  family: 'gpt-sol', version: [6, 0], routeGroup: 'codex', lowestEffort: 'medium', measuredWithoutEffort: true, covers: [], run,
};
const evidence = [opusRow, solCodexRow];

describe('guidance level, first match wins (#1701)', () => {
  it('follows the plan\'s table', () => {
    const level = (fields: Partial<Model> & Pick<Model, 'name'>) => resolveModelGuidance(model(fields), [], evidence);
    expect(level({ name: 'claude-opus-5-5', provider: 'claude-subscription', adapter: 'claude-cli' })).toEqual({ level: 'light', reason: { kind: 'measured', evidence: opusRow } });
    expect(level({ name: 'claude-opus-5-5', provider: 'anthropic', adapter: 'anthropic' }).level).toBe('light');
    expect(level({ name: 'claude-opus-6', provider: 'anthropic', adapter: 'anthropic' })).toEqual({ level: 'light', reason: { kind: 'newerVersion', evidence: opusRow } });
    expect(level({ name: 'opus', provider: 'claude-subscription', adapter: 'claude-cli' }).reason.kind).toBe('newerVersion');
    expect(level({ name: 'claude-opus-5-5', provider: 'anthropic', adapter: 'anthropic', reasoningEffort: 'low' })).toEqual({ level: 'full', reason: { kind: 'belowMeasuredEffort', evidence: opusRow } });
    expect(level({ name: 'claude-haiku-5-5', provider: 'anthropic', adapter: 'anthropic' })).toEqual({ level: 'full', reason: { kind: 'smallModel', namePart: 'haiku' } });
    expect(level({ name: 'gpt-6-luna', provider: 'codex', adapter: 'codex-cli' }).reason).toEqual({ kind: 'smallModel', namePart: 'luna' });
    expect(level({ name: 'gpt-6-sol', provider: 'codex', adapter: 'codex-cli' }).level).toBe('light');
    expect(level({ name: 'openai/gpt-6-sol', provider: 'openrouter' })).toEqual({ level: 'full', reason: { kind: 'notMeasured' } });
    expect(level({ name: 'qwen3:30b-a3b', provider: 'ollama', baseUrl: 'http://localhost:11434/v1' }).reason).toEqual({ kind: 'ownServer' });
    expect(level({ name: 'meta-llama/llama-3.1-8b-instruct', provider: 'openrouter' }).reason).toEqual({ kind: 'smallModel', namePart: '8b' });
    expect(level({ name: 'some-lab/new-model', provider: 'openrouter' })).toEqual({ level: 'full', reason: { kind: 'notMeasured' } });
  });

  it('keeps Full for anything on LM Studio, vLLM or another server the person runs, even a measured name', () => {
    expect(resolveModelGuidance(model({ name: 'claude-opus-5-5', provider: 'openai', adapter: 'openai', baseUrl: 'http://localhost:1234/v1' }), [], evidence).reason)
      .toEqual({ kind: 'ownServer' });
    expect(resolveModelGuidance(model({ name: 'claude-opus-5-5', provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1' }), [], evidence).level).toBe('light');
    expect(resolveModelGuidance(model({ name: 'x', provider: 'litellm' }), [], evidence).reason).toEqual({ kind: 'ownServer' });
  });

  it('reads small names as whole parts, so gemini and minimax are not "mini"', () => {
    expect(smallModelNamePart('gemini-3.1-pro')).toBeUndefined();
    expect(smallModelNamePart('minimax/minimax-m3')).toBeUndefined();
    expect(smallModelNamePart('gpt-4o-mini')).toBe('mini');
    expect(smallModelNamePart('gemini-3.8-flash-lite')).toBe('flash-lite');
    expect(smallModelNamePart('nvidia/nemotron-3-super-120b-a12b:free')).toBe('free');
    expect(smallModelNamePart('Qwen/Qwen3-30B-A3B-Instruct-2507')).toBe('30b');
    expect(smallModelNamePart('deepseek/deepseek-v4-flash')).toBeUndefined();
    expect(smallModelNamePart('qwen3-235b-a22b')).toBeUndefined();
  });

  it('lets a small family with its own evidence row have Light', () => {
    const haikuRow: GuidanceEvidenceRow = { ...opusRow, family: 'claude-haiku', version: [5, 5] };
    expect(resolveModelGuidance(model({ name: 'claude-haiku-5-5', provider: 'anthropic', adapter: 'anthropic' }), [], [haikuRow]).level).toBe('light');
  });

  it('gives a fallback policy its own choice, else its most careful member', () => {
    const opus = model({ name: 'claude-opus-5-5', provider: 'anthropic', adapter: 'anthropic' });
    const local = model({ name: 'qwen3:30b', provider: 'ollama' });
    const policy = model({ id: 'policy', name: 'policy/main', fallbackPolicy: { modelIds: [opus.id, local.id] } });
    expect(resolveModelGuidance(policy, [opus, local], evidence)).toEqual({ level: 'full', reason: { kind: 'policyMember', modelId: local.id } });
    const onlyOpus = { ...policy, fallbackPolicy: { modelIds: [opus.id, 'claude-opus-6'] } };
    const opus6 = model({ name: 'claude-opus-6', provider: 'anthropic', adapter: 'anthropic' });
    expect(resolveModelGuidance(onlyOpus, [opus, opus6], evidence).level).toBe('light');
    expect(resolveModelGuidance({ ...onlyOpus, guidance: 'full' }, [opus, opus6], evidence)).toEqual({ level: 'full', reason: { kind: 'choice' } });
  });

  it('honours the person\'s choice of Light, even for a small model', () => {
    expect(resolveModelGuidance(model({ name: 'claude-haiku-5-5', provider: 'anthropic', adapter: 'anthropic', guidance: 'light' }), [], evidence))
      .toEqual({ level: 'light', reason: { kind: 'choice' } });
  });

  it('honours the person\'s choice of Full', () => {
    expect(resolveModelGuidance(model({ name: 'claude-opus-5-5', provider: 'anthropic', adapter: 'anthropic', guidance: 'full' }), [], evidence))
      .toEqual({ level: 'full', reason: { kind: 'choice' } });
  });

  it('lets a generation\'s smallest measured model cover its larger siblings, only in that generation and route group', () => {
    const haiku: GuidanceEvidenceRow = { ...opusRow, family: 'claude-haiku', covers: ['claude-sonnet', 'claude-opus'] };
    const luna: GuidanceEvidenceRow = { ...solCodexRow, family: 'gpt-luna', covers: ['gpt-terra', 'gpt-sol'] };
    const level = (fields: Partial<Model> & Pick<Model, 'name'>) => resolveModelGuidance(model(fields), [], [haiku, luna]);
    const anthropic = { provider: 'anthropic', adapter: 'anthropic' } as const;
    const codex = { provider: 'codex', adapter: 'codex-cli' } as const;

    expect(level({ name: 'claude-haiku-5-5', ...anthropic })).toEqual({ level: 'light', reason: { kind: 'measured', evidence: haiku } });
    expect(level({ name: 'claude-opus-5-5', ...anthropic })).toEqual({ level: 'light', reason: { kind: 'covered', evidence: haiku } });
    expect(level({ name: 'anthropic/claude-sonnet-5.5', provider: 'openrouter' })).toEqual({ level: 'light', reason: { kind: 'covered', evidence: haiku } });
    expect(level({ name: 'gpt-6-sol', ...codex })).toEqual({ level: 'light', reason: { kind: 'covered', evidence: luna } });

    // Another generation, another route group, or a family the row does not name: Full.
    expect(level({ name: 'claude-opus-6', ...anthropic }).reason).toEqual({ kind: 'notMeasured' });
    expect(level({ name: 'claude-sonnet-5', ...anthropic }).reason).toEqual({ kind: 'notMeasured' });
    expect(level({ name: 'claude-opus-5-5', provider: 'codex', adapter: 'codex-cli' }).reason).toEqual({ kind: 'notMeasured' });
    expect(level({ name: 'claude-fable-5-5', ...anthropic }).reason).toEqual({ kind: 'notMeasured' });
    expect(level({ name: 'openai/gpt-6.1-terra', provider: 'openrouter' }).reason).toEqual({ kind: 'notMeasured' });
    expect(level({ name: 'gpt-6-sol', provider: 'openrouter' }).reason).toEqual({ kind: 'notMeasured' });
    expect(level({ name: 'opus', provider: 'claude-subscription', adapter: 'claude-cli' }).reason).toEqual({ kind: 'notMeasured' });

    // Effort below the level measured still means Full.
    expect(level({ name: 'claude-opus-5-5', ...anthropic, reasoningEffort: 'low' })).toEqual({ level: 'full', reason: { kind: 'belowMeasuredEffort', evidence: haiku } });
  });

  it('gives every model Full while no evidence is recorded', () => {
    expect(resolveModelGuidance(model({ name: 'claude-opus-5-5', provider: 'anthropic', adapter: 'anthropic' })).level).toBe('full');
  });
});
