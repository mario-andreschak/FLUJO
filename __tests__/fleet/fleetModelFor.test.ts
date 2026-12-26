/** @jest-environment node */
/**
 * The saved Fleet model is what every pick of a machine's model or agent runs, so its relay key is replaced only when
 * the relay no longer accepts it: a new key would cut off a turn that runs with the old one.
 */
const store = { models: [] as Array<Record<string, unknown>>, relay: { tokens: [] } as { tokens: Array<Record<string, unknown>> } };

jest.mock('@/backend/services/model', () => ({
  modelService: {
    loadModels: async () => structuredClone(store.models),
    addModel: jest.fn(async (model: Record<string, unknown>) => { store.models.push(structuredClone(model)); return { success: true, model }; }),
    updateModel: jest.fn(async (model: Record<string, unknown>) => {
      store.models = store.models.map((item) => (item.id === model.id ? structuredClone(model) : item));
      return { success: true, model };
    }),
  },
}));
jest.mock('@/backend/services/mcp', () => ({ mcpService: {} }));
jest.mock('@/backend/services/fleet/store', () => ({
  ...jest.requireActual<object>('@/backend/services/fleet/store'),
  readFleetState: async () => structuredClone(store.relay),
  updateFleetState: async (_name: string, _fallback: unknown, change: (state: unknown) => { value: typeof store.relay; result: unknown }) => {
    const { value, result } = change(structuredClone(store.relay));
    store.relay = value;
    return result;
  },
}));
jest.mock('@/backend/services/fleet/client', () => ({ fleetJson: jest.fn(), fleetFetch: jest.fn() }));
jest.mock('@/backend/services/fleet/links', () => ({
  getLink: jest.fn(),
  linkName: (link: { localName?: string; card: { name: string } }) => link.localName ?? link.card.name,
}));
jest.mock('@/backend/services/fleet/localOrigin', () => ({ localOrigin: () => 'http://127.0.0.1:4200' }));

import type { FleetLinkRecord, FleetOffers, FleetScope } from '@/shared/types/fleet';
import { fleetJson } from '@/backend/services/fleet/client';
import { getLink } from '@/backend/services/fleet/links';
import { fleetModelFor, renewKeyOfModel } from '@/backend/services/fleet/use';
import { modelService } from '@/backend/services/model';

const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';
const OFFERS: FleetOffers = { models: [], agents: [{ id: 'w', name: 'Writer', callAs: 'flow-Writer' }], tools: [] };
const link = (scopesHeld: FleetScope[] = ['read', 'models']): FleetLinkRecord => ({
  machineId: MACHINE, localName: 'Basement', scopesGranted: [], scopesHeld, pairedAt: '',
  card: { protocol: 1, machineId: MACHINE, publicKey: 'k', name: 'box-1', kind: 'desktop', flujoVersion: '3.51.3', platform: 'linux', addresses: [], issuedAt: '' },
});

beforeEach(() => {
  store.models = [];
  store.relay = { tokens: [] };
  jest.clearAllMocks();
  jest.mocked(getLink).mockResolvedValue(link());
  jest.mocked(fleetJson).mockResolvedValue(OFFERS);
});

it('uses the saved model as it is, without asking the machine or replacing its key', async () => {
  const made = await fleetModelFor(MACHINE, { kind: 'agent', id: 'flow-Writer' });
  const tokens = structuredClone(store.relay.tokens);
  jest.mocked(fleetJson).mockRejectedValue(new Error('asleep'));
  expect(await fleetModelFor(MACHINE, { kind: 'agent', id: 'flow-Writer' })).toEqual(made);
  expect(await fleetModelFor(MACHINE, { kind: 'agent', id: 'writer' })).toEqual(made);
  expect(store.relay.tokens).toEqual(tokens);
  expect(modelService.updateModel).not.toHaveBeenCalled();
});

it('makes one model when it is picked several times at once', async () => {
  const picks = await Promise.all([1, 2, 3].map(() => fleetModelFor(MACHINE, { kind: 'agent', id: 'flow-Writer' })));
  expect(new Set(picks.map((model) => model.ApiKey)).size).toBe(1);
  expect(modelService.addModel).toHaveBeenCalledTimes(1);
  expect(store.relay.tokens).toHaveLength(1);
});

it('makes the saved model usable again when its key was retired, as unlinking does', async () => {
  const made = await fleetModelFor(MACHINE, { kind: 'agent', id: 'flow-Writer' });
  store.relay = { tokens: [] };
  const again = await fleetModelFor(MACHINE, { kind: 'agent', id: 'flow-Writer' });
  expect(again.id).toBe(made.id);
  expect(again.ApiKey).not.toBe(made.ApiKey);
  expect(store.models).toHaveLength(1);
});

it('gives a model one new key also when several of its chats ask at once', async () => {
  const made = await fleetModelFor(MACHINE, { kind: 'agent', id: 'flow-Writer' });
  store.relay = { tokens: [] };
  const keys = await Promise.all([1, 2].map(() => renewKeyOfModel(MACHINE, made.id)));
  expect(new Set(keys).size).toBe(1);
  expect(store.models[0]).toMatchObject({ id: made.id, ApiKey: keys[0] });
  expect(store.relay.tokens).toHaveLength(1);
});

it('says what to do when the machine is not linked or does not share its agents, with the name it has here', async () => {
  jest.mocked(getLink).mockResolvedValue(link(['read']));
  await expect(fleetModelFor(MACHINE, { kind: 'agent', id: 'flow-Writer' })).rejects.toMatchObject({
    problem: { code: 'SCOPE_DENIED', message: expect.stringMatching(/^Basement does not let/), action: expect.stringMatching(/^On Basement, open Machines/) },
  });
  jest.mocked(getLink).mockResolvedValue(null);
  await expect(fleetModelFor(MACHINE, { kind: 'agent', id: 'flow-Writer' })).rejects.toMatchObject({ problem: { code: 'NOT_LINKED' } });
});
