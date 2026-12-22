/**
 * Fleet models (#1954): a model of another machine that "Use here" made usable here. Models saved before it become
 * Fleet models by themselves, each points at the relay of its own machine, and names follow the machine's name.
 */
import type { Model } from '@/shared/types/model';
import {
  asFleetModel,
  fleetMachineOf,
  fleetModelName,
  followedFleetModelName,
  hasAutomaticFleetName,
  isFleetModel,
} from '@/shared/fleetModels';
import { withCurrentFleetModels } from '@/backend/services/model/storedModels';

const ONE = 'm_abcdefghijklmnopqrstuvwxyz';
const TWO = 'm_zyxwvutsrqponmlkjihgfedcba';
const relay = (machineId: string) => `http://127.0.0.1:4200/api/fleet/machines/${machineId}/v1`;

function legacy(overrides: Partial<Model> = {}): Model {
  return {
    id: `fleet:${ONE}:0123456789ab`,
    name: 'model-Claude Haiku',
    displayName: 'Claude Haiku on Fly.io 1',
    provider: 'openai',
    adapter: 'openai',
    baseUrl: relay(ONE),
    ApiKey: 'encrypted:relay-key',
    ...overrides,
  } as Model;
}

describe('what counts as a Fleet model', () => {
  it('knows Fleet models, and "Use here" models saved before #1954 by their id and relay address', () => {
    expect(isFleetModel({ id: 'x', provider: 'fleet' })).toBe(true);
    expect(isFleetModel(legacy())).toBe(true);
    expect(isFleetModel(legacy({ baseUrl: 'https://api.openai.com/v1' }))).toBe(false);
    expect(isFleetModel({ id: 'mine', provider: 'openai', baseUrl: relay(ONE) })).toBe(false);
    expect(isFleetModel(null)).toBe(false);
  });

  it('takes the machine from the id first, because the relay key was made for that machine', () => {
    expect(fleetMachineOf(legacy({ baseUrl: relay(TWO) }))).toBe(ONE);
    expect(fleetMachineOf({ id: 'renamed', baseUrl: relay(TWO) })).toBe(TWO);
  });
});

describe('old "Use here" models', () => {
  it('become Fleet models and keep their relay key', () => {
    const current = asFleetModel(legacy());
    expect(current).toMatchObject({
      provider: 'fleet', adapter: 'fleet', supportsTools: true, baseUrl: relay(ONE), ApiKey: 'encrypted:relay-key',
      fleet: { machineId: ONE, offered: 'Claude Haiku', callAs: 'model-Claude Haiku', kind: 'model' },
    });
    expect(asFleetModel(legacy({ name: 'flow-Writer' })).fleet).toMatchObject({ kind: 'agent', offered: 'Writer' });
    expect(asFleetModel(current)).toBe(current);
  });

  it('lose the English description "Use here" wrote, and keep one the person wrote', () => {
    expect(asFleetModel(legacy({ description: 'Model "Claude Haiku" running on Fly.io 1, reached through Fleet.' })).description).toBeUndefined();
    const written = asFleetModel(legacy({ description: 'Model "Claude Haiku" of Fly.io 1. It runs there with that machine\'s tools.' }));
    expect(written.description).toBeUndefined();
    expect(asFleetModel(written)).toBe(written);
    expect(asFleetModel(legacy({ description: 'My helper for the build box' })).description).toBe('My helper for the build box');
  });

  it('point at the relay of the machine their id names, so a crossed model cannot reach another machine', () => {
    const crossed = asFleetModel(legacy({ baseUrl: relay(TWO) }));
    expect(crossed.baseUrl).toBe(relay(ONE));
    expect(crossed.fleet?.machineId).toBe(ONE);
    const fleetCrossed = asFleetModel({ ...crossed, baseUrl: relay(TWO) });
    expect(fleetCrossed.baseUrl).toBe(relay(ONE));
  });

  it('are healed when the model list is read, and counted so they are written back', () => {
    const other = { id: 'gpt', name: 'gpt-5', provider: 'openai', baseUrl: 'https://api.openai.com/v1' } as Model;
    const { models, healed } = withCurrentFleetModels([other, legacy()]);
    expect(healed).toBe(1);
    expect(models[0]).toBe(other);
    expect(models[1].provider).toBe('fleet');
    const again = withCurrentFleetModels(models);
    expect(again).toEqual({ models, healed: 0 });
  });
});

describe('names', () => {
  it('name the model and the machine, the same in every language', () => {
    expect(fleetModelName('Claude Haiku', 'Fly.io 1')).toBe('Claude Haiku · Fly.io 1');
  });

  it('follow the machine while the model still has the name FLUJO gave it', () => {
    const old = asFleetModel(legacy());
    expect(followedFleetModelName(old, 'Fly.io 1')).toBe('Claude Haiku · Fly.io 1');
    const named = { ...old, displayName: 'Claude Haiku · Fly.io 1', fleet: { ...old.fleet!, shownAs: 'Claude Haiku · Fly.io 1' } };
    expect(followedFleetModelName(named, 'Fly.io 1')).toBeNull();
    expect(followedFleetModelName(named, 'Berlin box')).toBe('Claude Haiku · Berlin box');
    expect(followedFleetModelName(old, 'Berlin box', 'Fly.io 1')).toBe('Claude Haiku · Berlin box');
  });

  it('never replace a name the person chose', () => {
    const chosen = { ...asFleetModel(legacy()), displayName: 'My Haiku' };
    expect(hasAutomaticFleetName(chosen, ['Fly.io 1'])).toBe(false);
    expect(followedFleetModelName(chosen, 'Berlin box', 'Fly.io 1')).toBeNull();
  });
});
