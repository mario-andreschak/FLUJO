/** Who pays for an AI of another machine is told by that machine and kept with the AI here, so it is known while the machine is off. */
const store = { models: [] as Array<Record<string, unknown>> };

jest.mock('@/backend/services/model', () => ({
  modelService: {
    loadModels: jest.fn(async () => structuredClone(store.models)),
    updateModel: jest.fn(async (model: Record<string, unknown>) => {
      store.models = store.models.map(item => item.id === model.id ? { ...structuredClone(model), ApiKey: item.ApiKey } : item);
      return { success: true, model };
    }),
  },
}));

import { modelService } from '@/backend/services/model';
import { rememberPaymentsOf } from '@/backend/services/fleet/paymentsThere';
import { connectionOf, paymentOf } from '@/shared/types/model/connection';
import type { Model } from '@/shared/types/model';
import type { FleetOffers } from '@/shared/types/fleet';

const LAPTOP = 'm_abcdefghijklmnopqrstuvwxyz';
const model = (more: Partial<Model>): Model => ({ id: 'a', name: 'a', ApiKey: '', ...more });
const brain = (callAs: string, id: string) => ({
  id: `fleet:${LAPTOP}:${id.padStart(12, '0')}`, name: callAs, displayName: `Brain · Laptop`, provider: 'fleet', adapter: 'fleet', ApiKey: 'encrypted:key', supportsTools: true,
  baseUrl: `http://127.0.0.1:4200/api/fleet/machines/${LAPTOP}/v1`,
  fleet: { machineId: LAPTOP, offered: 'Brain', callAs, kind: 'model', shownAs: 'Brain · Laptop' },
});
const offers = (...models: FleetOffers['models']) => ({ models });

beforeEach(() => {
  jest.clearAllMocks();
  store.models = [brain('model-Brain', '1'), brain('model-Other', '2'), { id: 'own', name: 'gpt', provider: 'openai', ApiKey: 'x' }];
});

it('is kept with the AI, with its key, and written only when it changed', async () => {
  const told = offers({ id: 'b', name: 'Brain', callAs: 'model-Brain', payment: 'chatgpt' });
  await rememberPaymentsOf(LAPTOP, told);
  await rememberPaymentsOf(LAPTOP, told);
  expect(modelService.updateModel).toHaveBeenCalledTimes(1);
  expect(store.models[0]).toMatchObject({ ApiKey: 'encrypted:key', fleet: { payment: 'chatgpt', shownAs: 'Brain · Laptop' } });
  expect(connectionOf(store.models[0] as unknown as Model)).toEqual({ kind: 'machine', name: 'Laptop', payment: 'chatgpt' });
});

it('stays unknown with an older machine that does not say it', async () => {
  await rememberPaymentsOf(LAPTOP, offers({ id: 'b', name: 'Brain', callAs: 'model-Brain' }));
  expect(modelService.updateModel).not.toHaveBeenCalled();
});

const plan = model({ id: 'plan', provider: 'claude-subscription', adapter: 'claude-cli' });
it.each([
  [plan, 'claude'],
  [model({ provider: 'openrouter', adapter: 'openai', baseUrl: 'https://openrouter.ai/api/v1', ApiKey: 'x' }), 'perUse'],
  [model({ provider: 'ollama', adapter: 'openai', baseUrl: 'http://localhost:11434/v1' }), 'nothing'],
  [model({ provider: 'openai', adapter: 'openai', baseUrl: 'http://workshop:8000/v1', ApiKey: 'x' }), undefined],
  [model({ fallbackPolicy: { modelIds: ['plan'] } as Model['fallbackPolicy'] }), 'claude'],
])('is told to other machines without a key or an address', (item, payment) => {
  expect(paymentOf(item, [plan])).toBe(payment);
});
