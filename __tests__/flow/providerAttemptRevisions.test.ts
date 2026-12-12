/**
 * #1701 plan PR 1: each model.attempt names the exact system prompt and tool
 * list it sent, as opaque fingerprints, so runs can be grouped by the FLUJO
 * text a model saw. The text itself is never stored.
 */
const recorded: Array<Record<string, unknown>> = [];
jest.mock('@/backend/services/statistics', () => ({
  classifyStatisticsError: () => 'unknown',
  createStatisticsEvent: (input: Record<string, unknown>) => input,
  recordStatisticsEvent: (event: Record<string, unknown>) => { recorded.push(event); },
  credentialFingerprint: async (value: string) => `cred_${jest.requireActual('node:crypto').createHash('sha256').update(value).digest('hex').slice(0, 24)}`,
}));

import { createProviderAttemptRecorder, usageFromProviderResult, wireRevisions } from '@/backend/execution/flow/handlers/providerAttemptStatistics';
import type { Model } from '@/shared/types/model';

const model = { id: 'model-a', name: 'Model A', provider: 'openai', adapter: 'openai' } as Model;
const tools = [{ type: 'function', function: { name: 'list_mail', parameters: {} } }];
const messages = [
  { role: 'system', content: 'FLUJO system prompt' },
  { role: 'user', content: 'private request text' },
];

beforeEach(() => { recorded.length = 0; });

it('records prompt and tool fingerprints that change with the text and never contain it', async () => {
  const same = await wireRevisions({ messages, tools });
  const otherPrompt = await wireRevisions({ messages: [{ role: 'system', content: 'Other prompt' }], tools });
  const otherRequest = await wireRevisions({ messages: [messages[0], { role: 'user', content: 'different request' }], tools });
  expect(same).toEqual({ promptRevisionId: expect.stringMatching(/^rev_/), toolDefinitionRevisionId: expect.stringMatching(/^rev_/) });
  expect(otherPrompt?.promptRevisionId).not.toBe(same?.promptRevisionId);
  expect(otherPrompt?.toolDefinitionRevisionId).toBe(same?.toolDefinitionRevisionId);
  expect(otherRequest).toEqual(same);
  expect(JSON.stringify(same)).not.toContain('FLUJO system prompt');
  expect(await wireRevisions({ messages: [messages[1]] })).toBeUndefined();
});

it('puts the fingerprints on each attempt of the call', async () => {
  const record = createProviderAttemptRecorder({
    runId: 'run-1', invocationId: 'inv-1', routing: () => ({ model }), revisionMaterial: { messages, tools },
  });
  await new Promise((resolve) => setImmediate(resolve));
  record({ outcome: 'completed', durationMs: 5 });
  record({ outcome: 'completed', durationMs: 6 });
  expect(recorded).toHaveLength(2);
  expect(recorded[0].revisions).toEqual(await wireRevisions({ messages, tools }));
  expect(recorded[1].revisions).toEqual(recorded[0].revisions);
});

it('names the guidance level of the step on each attempt, and keeps it through validation (#1701 plan PR 11a)', async () => {
  const record = createProviderAttemptRecorder({ runId: 'run-2', invocationId: 'inv-2', routing: () => ({ model }), guidance: 'full' });
  record({ outcome: 'completed', durationMs: 5 });
  expect(recorded[0].guidance).toBe('full');
  const { sanitizeStatisticsEvent, STATISTICS_SCHEMA_VERSION } = jest.requireActual('@/shared/types/statistics') as typeof import('@/shared/types/statistics');
  const event = { schemaVersion: STATISTICS_SCHEMA_VERSION, eventId: 'evt_1', type: 'model.attempt', timestamp: '2026-12-11T00:00:00.000Z', runId: 'run-2',
    model: { id: 'model-a' }, provider: { id: 'openai' }, attempt: 1, outcome: 'completed', durationMs: 5 };
  expect(sanitizeStatisticsEvent({ ...event, guidance: 'light' })).toMatchObject({ guidance: 'light' });
  expect(sanitizeStatisticsEvent({ ...event, guidance: 'shouty' })).not.toHaveProperty('guidance');
});

it('keeps the dollars the AI server reported for a call, and never makes one up (#1701 F7 real runs)', () => {
  expect(usageFromProviderResult({ usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.00042 } }, undefined)).toMatchObject({ inputTokens: 10, outputTokens: 2, reportedCostUsd: 0.00042 });
  expect(usageFromProviderResult({ usage: { prompt_tokens: 10, completion_tokens: 2 } }, undefined)?.reportedCostUsd).toBeUndefined();
  const { sanitizeStatisticsEvent, STATISTICS_SCHEMA_VERSION } = jest.requireActual('@/shared/types/statistics') as typeof import('@/shared/types/statistics');
  const event = { schemaVersion: STATISTICS_SCHEMA_VERSION, eventId: 'evt_2', type: 'model.attempt', timestamp: '2026-12-11T00:00:00.000Z', runId: 'run-3',
    model: { id: 'model-a' }, provider: { id: 'openrouter' }, attempt: 1, outcome: 'completed', durationMs: 5 };
  expect(sanitizeStatisticsEvent({ ...event, usage: { inputTokens: 10, reportedCostUsd: 0.00042 } })).toMatchObject({ usage: { reportedCostUsd: 0.00042 } });
  const dropped = sanitizeStatisticsEvent({ ...event, usage: { inputTokens: 10, reportedCostUsd: 'free' } });
  expect(dropped).toMatchObject({ usage: { inputTokens: 10 } });
  expect(dropped && 'usage' in dropped ? dropped.usage : undefined).not.toHaveProperty('reportedCostUsd');
});
