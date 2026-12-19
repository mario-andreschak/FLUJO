import {
  applyModelOverrides,
  getConversationModelCapabilities,
  sanitizeConversationModelOverrides,
  validateConversationModelOverrides,
  withListedCapabilities,
  type Model,
} from '@/shared/types/model';
import {
  getQuickChatModelId,
  synthesizeQuickChatFlow,
  withQuickChatModel,
} from '@/utils/shared/quickChat';

function makeModel(overrides: Partial<Model>): Model {
  return {
    id: 'model-1',
    name: 'gpt-5',
    displayName: 'GPT-5',
    provider: 'openai',
    adapter: 'openai-responses',
    ApiKey: '',
    ...overrides,
  };
}

describe('conversation model overrides', () => {
  describe('validateConversationModelOverrides', () => {
    it('accepts null, undefined, and empty objects as clearing overrides', () => {
      expect(validateConversationModelOverrides(null)).toEqual({ ok: true, value: undefined });
      expect(validateConversationModelOverrides(undefined)).toEqual({ ok: true, value: undefined });
      expect(validateConversationModelOverrides({})).toEqual({ ok: true, value: undefined });
    });

    it('rejects non-object values and arrays', () => {
      expect(validateConversationModelOverrides('high').ok).toBe(false);
      expect(validateConversationModelOverrides(42).ok).toBe(false);
      expect(validateConversationModelOverrides([]).ok).toBe(false);
    });

    it('accepts valid overrides and normalizes numeric strings', () => {
      const res = validateConversationModelOverrides({
        reasoningEffort: 'high',
        thinkingLevel: 'medium',
        serviceTier: 'priority',
        temperature: '0.7',
        maxTokens: '4096',
      });
      expect(res).toEqual({
        ok: true,
        value: {
          reasoningEffort: 'high',
          thinkingLevel: 'medium',
          serviceTier: 'priority',
          temperature: 0.7,
          maxTokens: 4096,
        },
      });
    });

    it('rejects invalid enum and out-of-range numeric values', () => {
      expect(validateConversationModelOverrides({ reasoningEffort: 'bogus' }).ok).toBe(false);
      expect(validateConversationModelOverrides({ thinkingLevel: 'xhigh' }).ok).toBe(false);
      expect(validateConversationModelOverrides({ serviceTier: 'turbo' }).ok).toBe(false);
      expect(validateConversationModelOverrides({ temperature: 3 }).ok).toBe(false);
      expect(validateConversationModelOverrides({ temperature: -0.1 }).ok).toBe(false);
      expect(validateConversationModelOverrides({ maxTokens: 0 }).ok).toBe(false);
      expect(validateConversationModelOverrides({ maxTokens: -50 }).ok).toBe(false);
    });
  });

  describe('sanitizeConversationModelOverrides', () => {
    it('narrows overrides to capabilities supported by a Codex model', () => {
      const codex = makeModel({ provider: 'codex', adapter: 'codex-cli', name: 'gpt-5' });
      const sanitized = sanitizeConversationModelOverrides(
        {
          reasoningEffort: 'high',
          thinkingLevel: 'high',
          serviceTier: 'priority',
          temperature: 0.5,
          maxTokens: 2048,
        },
        codex,
      );
      expect(sanitized).toEqual({ reasoningEffort: 'high', serviceTier: 'priority' });
    });

    it('narrows overrides to capabilities supported by a Gemini 3 model', () => {
      const gemini = makeModel({
        id: 'gem-3',
        provider: 'gemini',
        adapter: 'gemini',
        name: 'gemini-3-flash-preview',
      });
      const sanitized = sanitizeConversationModelOverrides(
        {
          reasoningEffort: 'high',
          thinkingLevel: 'medium',
          serviceTier: 'priority',
          temperature: 0.8,
          maxTokens: 8192,
        },
        gemini,
      );
      expect(sanitized).toEqual({
        thinkingLevel: 'medium',
        temperature: 0.8,
        maxTokens: 8192,
      });
    });

    it('preserves overrides on fallback policies so member filtering happens at dispatch', () => {
      const fallback = makeModel({
        id: 'fb-1',
        name: 'fallback',
        fallbackPolicy: {
          modelIds: ['m1', 'm2'],
          triggers: ['rate_limit'],
        },
      });
      const sanitized = sanitizeConversationModelOverrides(
        { reasoningEffort: 'high', thinkingLevel: 'low', temperature: 0.5 },
        fallback,
      );
      expect(sanitized).toEqual({
        reasoningEffort: 'high',
        thinkingLevel: 'low',
        temperature: 0.5,
      });
    });
  });

  describe('getConversationModelCapabilities', () => {
    const claude = makeModel({ id: 'claude', provider: 'anthropic', adapter: 'anthropic', name: 'claude-opus-5-5' });
    const gpt = makeModel({ id: 'gpt', provider: 'openai', adapter: 'openai-responses', name: 'gpt-5' });
    const gemini = makeModel({ id: 'gemini', provider: 'gemini', adapter: 'gemini', name: 'gemini-3-flash-preview' });
    const group = (...members: Model[]) => getConversationModelCapabilities(makeModel({
      id: 'group',
      fallbackPolicy: { modelIds: members.map((member) => member.id), triggers: ['rate_limit'] },
    }), members);

    it('offers a fallback group only the levels every member with that setting takes', () => {
      expect(group(claude, gpt).effortLevels).toEqual(['low', 'medium', 'high']);
      expect(group(claude).effortLevels).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    });

    it('offers a setting that only some members have', () => {
      const mixed = group(gpt, gemini);
      expect(mixed.effortLevels).toEqual(['low', 'medium', 'high']);
      expect(mixed.thinkingLevels).toContain('low');
      expect(mixed.creativity).toEqual({ min: 0, max: 2, step: 0.1 });
      expect(mixed.maxOutputTokens).toBe(true);
    });
  });

  describe('withListedCapabilities', () => {
    const general = { effortLevels: ['low', 'medium', 'high', 'max'] as Model['reasoningEffort'][] as never, priority: true, maxOutputTokens: false };

    it('keeps only the efforts and speeds the connection lists for the model', () => {
      expect(withListedCapabilities(general, 'codex-cli', { reasoningEfforts: ['low', 'high', 'unknown'], serviceTiers: [] }))
        .toMatchObject({ effortLevels: ['low', 'high'], priority: false });
      expect(withListedCapabilities(general, 'antigravity-cli', { reasoningEfforts: ['high'] }).effortLevels).toEqual(['high']);
      expect(withListedCapabilities(general, 'antigravity-cli', {}).effortLevels).toBeUndefined();
    });

    it('changes nothing without a list', () => {
      expect(withListedCapabilities(general, 'codex-cli', undefined)).toBe(general);
      expect(withListedCapabilities(general, 'codex-cli', {}).effortLevels).toEqual(general.effortLevels);
      expect(withListedCapabilities(general, 'openai', { reasoningEfforts: ['low'] })).toBe(general);
    });
  });

  describe('applyModelOverrides', () => {
    it('returns a shallow copy without mutating a frozen catalog Model', () => {
      const frozenModel = Object.freeze(
        makeModel({
          provider: 'openai',
          adapter: 'openai-responses',
          name: 'gpt-5',
          reasoningEffort: 'low',
          maxTokens: 1024,
        }),
      );

      const effective = applyModelOverrides(frozenModel, {
        reasoningEffort: 'high',
        serviceTier: 'priority',
        thinkingLevel: 'high',
        maxTokens: 4096,
      });

      expect(effective).not.toBe(frozenModel);
      expect(frozenModel.reasoningEffort).toBe('low');
      expect(frozenModel.maxTokens).toBe(1024);

      expect(effective.reasoningEffort).toBe('high');
      expect(effective.serviceTier).toBeUndefined();
      expect(effective.maxTokens).toBe(4096);
      expect(effective.thinkingLevel).toBeUndefined();
    });

    it('returns the original reference when no overrides apply', () => {
      const model = makeModel({
        provider: 'openai',
        adapter: 'openai-responses',
        name: 'gpt-5',
      });
      expect(applyModelOverrides(model, undefined)).toBe(model);
      expect(applyModelOverrides(model, { thinkingLevel: 'high' })).toBe(model);
    });
  });

  describe('Quick Chat flow snapshot model helpers', () => {
    it('extracts and updates the boundModel without mutating the original snapshot', () => {
      const flow = synthesizeQuickChatFlow(
        { conversationId: 'conv-1', modelId: 'model-a' },
        { models: [{ id: 'model-a', name: 'a' }], servers: [] },
      ).flow!;
      expect(getQuickChatModelId(flow)).toBe('model-a');

      const updated = withQuickChatModel(flow, 'model-b');
      expect(getQuickChatModelId(updated)).toBe('model-b');
      // Original snapshot untouched
      expect(getQuickChatModelId(flow)).toBe('model-a');
      expect(updated.id).toBe(flow.id);
      expect(updated.edges).toEqual(flow.edges);
    });
  });
});
