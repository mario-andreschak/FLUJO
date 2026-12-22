/**
 * Fleet models (#1954) are named "<model> · <machine>" with the name this FLUJO gives the machine, so a rename on
 * the Fleet page renames them; a name the person chose stays.
 */
const store = { models: [] as Array<Record<string, unknown>>, links: [] as Array<Record<string, unknown>> };

jest.mock('@/backend/services/model', () => ({
  modelService: {
    loadModels: jest.fn(async () => structuredClone(store.models)),
    updateModel: jest.fn(async (model: Record<string, unknown>) => {
      store.models = store.models.map(item => item.id === model.id ? { ...structuredClone(model), ApiKey: item.ApiKey } : item);
      return { success: true, model };
    }),
  },
}));
jest.mock('@/backend/services/fleet/linkStore', () => ({ readAllLinks: jest.fn(async () => structuredClone(store.links)) }));
jest.mock('@/backend/services/fleet/links', () => ({
  linkName: (link: { localName?: string; card: { name: string }; machineId: string }) => link.localName || link.card.name || link.machineId,
}));

import type { Model } from '@/shared/types/model';
import { modelService } from '@/backend/services/model';
import { saveFollowedFleetModelNames, withFollowedFleetModelNames } from '@/backend/services/fleet/fleetModelNames';

const ONE = 'm_abcdefghijklmnopqrstuvwxyz';
const TWO = 'm_zyxwvutsrqponmlkjihgfedcba';

function fleetModel(machineId: string, offered: string, displayName: string, shownAs = displayName) {
  return {
    id: `fleet:${machineId}:${offered.length.toString(16).padStart(12, '0')}`,
    name: `model-${offered}`, displayName, provider: 'fleet', adapter: 'fleet', ApiKey: 'encrypted:key',
    baseUrl: `http://127.0.0.1:4200/api/fleet/machines/${machineId}/v1`,
    fleet: { machineId, offered, callAs: `model-${offered}`, kind: 'model', shownAs },
  };
}

const link = (machineId: string, card: string, localName?: string) => ({
  machineId, card: { name: card }, scopesGranted: [], scopesHeld: ['models'], pairedAt: '', ...(localName ? { localName } : {}),
});

beforeEach(() => {
  jest.clearAllMocks();
  store.links = [link(ONE, 'flujo-fly-1', 'Fly.io 1'), link(TWO, 'flujo-fly-2', 'Fly.io 2')];
  store.models = [
    fleetModel(ONE, 'Claude Haiku', 'Claude Haiku · flujo-fly-1'),
    fleetModel(TWO, 'Codex', 'My Codex', 'Codex · Fly.io 2'),
    { id: 'local', name: 'gpt-5', displayName: 'GPT', provider: 'openai', ApiKey: 'encrypted:other' },
  ];
});

it('shows the machine\'s current name at once and saves it, keeping the relay key', async () => {
  const shown = await withFollowedFleetModelNames(store.models as unknown as Model[]);
  expect(shown.map(model => model.displayName)).toEqual(['Claude Haiku · Fly.io 1', 'My Codex', 'GPT']);
  await saveFollowedFleetModelNames();
  expect(modelService.updateModel).toHaveBeenCalledTimes(1);
  expect(store.models[0]).toMatchObject({ displayName: 'Claude Haiku · Fly.io 1', ApiKey: 'encrypted:key', fleet: { shownAs: 'Claude Haiku · Fly.io 1' } });
  expect(store.models[1].displayName).toBe('My Codex');
});

it('follows a rename of the machine', async () => {
  store.models[0] = fleetModel(ONE, 'Claude Haiku', 'Claude Haiku · Fly.io 1');
  store.links[0] = link(ONE, 'flujo-fly-1', 'Berlin');
  await saveFollowedFleetModelNames();
  expect(store.models[0].displayName).toBe('Claude Haiku · Berlin');
});

it('leaves the list alone when every name is current', async () => {
  store.models[0] = fleetModel(ONE, 'Claude Haiku', 'Claude Haiku · Fly.io 1');
  const models = store.models as unknown as Model[];
  expect(await withFollowedFleetModelNames(models)).toBe(models);
  expect(modelService.updateModel).not.toHaveBeenCalled();
});

it('never takes the name of another model', async () => {
  store.models[2] = { id: 'local', name: 'gpt-5', displayName: 'Claude Haiku · Fly.io 1', provider: 'openai' };
  await saveFollowedFleetModelNames();
  expect(modelService.updateModel).not.toHaveBeenCalled();
});
