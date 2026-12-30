import { callCost } from '@/backend/services/harness/comparisonTools';
import { modelBilling } from '@/backend/services/model/allowance/projection';
import { changesOf, draftOf } from '@/frontend/components/models/page/connectionDraft';
import { connectionLine } from '@/frontend/components/models/page/modelFacts';
import { translate } from '@/frontend/i18n/messages';
import { connectionOf, paymentOf } from '@/shared/types/model/connection';
import { stateOf } from '@/frontend/components/models/page/modelState';
import type { Model } from '@/shared/types/model';
import type { ModelAllowance } from '@/shared/types/model/allowance';

const model = (more: Partial<Model>): Model => ({ id: 'a', name: 'a', ApiKey: '', ...more });
const claude = model({ provider: 'claude-subscription', adapter: 'claude-cli' });
const openRouter = model({ provider: 'openrouter', adapter: 'openai', baseUrl: 'https://openrouter.ai/api/v1' });

it.each([
  [claude, { kind: 'plan', plan: 'claude' }],
  [model({ provider: 'codex', adapter: 'codex-cli' }), { kind: 'plan', plan: 'chatgpt' }],
  [model({ provider: 'openai', adapter: 'openai', baseUrl: 'http://localhost:11434/v1' }), { kind: 'here' }],
  [model({ provider: 'openai', adapter: 'openai', baseUrl: 'http://workshop:8000/v1', ApiKey: 'x' }), { kind: 'ownServer', name: 'workshop' }],
  [model({ provider: 'ollama', adapter: 'openai', baseUrl: 'http://localhost:11434/v1', name: 'qwen3.5:9b-flujo' }), { kind: 'here' }],
  [model({ provider: 'ollama', adapter: 'openai', baseUrl: 'http://localhost:11434/v1', name: 'gemma4:cloud' }), { kind: 'here' }],
  [model({ provider: 'openai', adapter: 'openai', baseUrl: 'http://192.168.1.7:11434/v1', name: 'my-writer', passedOnTo: 'ollama.com' }), { kind: 'cloud', name: 'ollama.com' }],
  [model({ provider: 'ollama', adapter: 'openai', baseUrl: 'http://workshop:11434/v1', name: 'my-writer', passedOnTo: 'ollama.com' }), { kind: 'cloud', name: 'ollama.com' }],
  [model({ provider: 'ollama', adapter: 'openai', baseUrl: 'http://localhost:11434/v1', name: 'my-writer', passedOnTo: 'workshop' }), { kind: 'ownServer', name: 'workshop' }],
  [model({ provider: 'ollama', adapter: 'openai', baseUrl: 'https://ollama.com/v1', name: 'gemma4:31b', ApiKey: 'x' }), { kind: 'key', service: 'Ollama', isMissing: false }],
  [model({ provider: 'a2a', adapter: 'a2a', a2a: { peerId: 'p' } }), { kind: 'agent' }],
  [{ ...openRouter, ApiKey: 'x' }, { kind: 'key', service: 'OpenRouter', isMissing: false }],
])('knows whose plan or key an AI uses, or where it runs', (item, expected) => {
  expect(connectionOf(item)).toEqual(expected);
});

it('never says that an AI on the internet costs nothing because it is asked here', () => {
  const inCloud = model({ provider: 'ollama', adapter: 'openai', baseUrl: 'http://localhost:11434/v1', name: 'my-writer', passedOnTo: 'ollama.com' });
  expect(modelBilling(inCloud)).toBe('api');
  expect(modelBilling({ ...inCloud, passedOnTo: undefined })).toBe('local');
  expect(paymentOf(inCloud, [])).toBe('perUse');
  expect(callCost({ model: inCloud, usage: undefined })).toEqual({ source: 'unknown' });
  expect(connectionLine(connectionOf(inCloud), { t: (key, values) => translate('en', key, values) })).toBe('Answers on the internet at ollama.com, through Ollama');
});

it('forgets who answered when the connection gets another AI', () => {
  const saved = model({ provider: 'ollama', adapter: 'openai', baseUrl: 'http://localhost:11434/v1', name: 'my-writer', passedOnTo: 'ollama.com', ApiKey: 'ollama' });
  const draft = draftOf(saved);
  expect(changesOf(draft, saved)).toEqual({});
  expect(changesOf({ ...draft, name: 'qwen3.5:9b' }, saved)).toEqual({ name: 'qwen3.5:9b', passedOnTo: null });
  expect(changesOf({ ...draft, name: 'my-poet', facts: { passedOnTo: 'ollama.com' } }, saved)).toEqual({ name: 'my-poet', passedOnTo: 'ollama.com' });
});

const now = Date.parse('2026-12-23T12:00:00Z');
const until = '2026-12-25T12:00:00.000Z';
const allowance = (remainingPercent: number): ModelAllowance => ({
  modelId: 'a', provider: 'claude', billing: 'subscription', status: 'available', observedAt: new Date(now).toISOString(),
  source: 'claude-sdk-usage', windows: [{ id: 'week', label: 'week', remainingPercent, resetAt: until }],
});
const state = (item: Model, more: Partial<Parameters<typeof stateOf>[1]> = {}) => stateOf(item, { allowance: undefined, now, signIns: [], tested: undefined, ...more });

it('says what is left of a plan and until when', () => {
  expect(state(claude, { allowance: allowance(41) })).toEqual({ kind: 'left', percent: 41, until });
  expect(state(claude, { allowance: allowance(0) })).toEqual({ kind: 'usedUp', until });
});

it('says nothing about an AI it knows nothing about', () => {
  expect(state(claude)).toBeUndefined();
  expect(state(claude, { signIns: [{ provider: 'claude-subscription', found: true, ready: false, next: 'check-sign-in' }] })).toBeUndefined();
});

it('says of an AI whose machine is away since when, before anything else about it', () => {
  expect(state(openRouter, { away: 'Not reachable since 7:46 AM', tested: 'works' })).toEqual({ kind: 'away', text: 'Not reachable since 7:46 AM' });
});

it('says what is missing', () => {
  const signIns = [{ provider: 'claude-subscription', found: true, ready: false, next: 'paste-token' }] as const;
  expect(state(claude, { signIns })).toEqual({ kind: 'signedOut', provider: 'claude-subscription' });
  expect(state({ ...claude, ApiKey: 'own token' }, { signIns })).toBeUndefined();
  expect(state(openRouter)).toEqual({ kind: 'noKey' });
  for (const provider of ['ollama', 'azure', 'litellm'] as const) expect(state({ ...openRouter, provider, baseUrl: '' }, { tested: 'fails' })).toEqual({ kind: 'noAddress' });
});

it('remembers what the last test said', () => {
  expect(state({ ...openRouter, ApiKey: 'x' }, { tested: 'works' })).toEqual({ kind: 'works' });
  expect(state({ ...openRouter, ApiKey: 'x' }, { tested: 'noTools' })).toEqual({ kind: 'noTools' });
  expect(state({ ...openRouter, ApiKey: 'x' }, { tested: 'fails' })).toEqual({ kind: 'fails' });
});
