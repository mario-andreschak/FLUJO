import { connectionOf } from '@/shared/types/model/connection';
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
  [model({ provider: 'a2a', adapter: 'a2a', a2a: { peerId: 'p' } }), { kind: 'agent' }],
  [{ ...openRouter, ApiKey: 'x' }, { kind: 'key', service: 'OpenRouter', isMissing: false }],
])('knows whose plan or key an AI uses, or where it runs', (item, expected) => {
  expect(connectionOf(item)).toEqual(expected);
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
