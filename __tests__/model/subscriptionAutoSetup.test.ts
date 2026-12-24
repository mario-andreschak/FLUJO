/**
 * #1740: with no models, a subscription already signed in on this computer
 * becomes a model on its own, once. Driven through the real model service and
 * storage (Jest's throwaway data folder); detection and the model lists are
 * stand-ins, so no real CLI or login is touched.
 */
import { StorageKey } from '@/shared/types/storage';
import type { Model } from '@/shared/types/model';
import type { DetectedSubscription, SubscriptionProvider } from '@/shared/types/model/subscriptions';

jest.mock('@/backend/services/flow/defaultAgent', () => ({ adoptFirstModelForDefaultAgent: jest.fn(async () => false) }));

import { modelService } from '@/backend/services/model';
import {
  _resetSubscriptionAutoSetupForTests,
  addDetectedSubscriptionModels,
  suggestSubscriptionModel,
  type AutoSetupDependencies,
} from '@/backend/services/model/subscriptionAutoSetup';
import { clearItem, loadItem, saveItem } from '@/utils/storage/backend';
import { ensureWorkspaceDirs } from '@/utils/workspace';

const READY: DetectedSubscription[] = [
  { provider: 'codex', found: true, ready: true },
  { provider: 'claude-subscription', found: true, ready: false, next: 'paste-token' },
  { provider: 'antigravity-cli', found: true, ready: false, next: 'check-sign-in' },
];

type Listed = Partial<Record<SubscriptionProvider, string[]>>;

/** By default only Codex lists models: agy is found but not signed in to Google. */
function dependencies(detected: DetectedSubscription[] = READY, ids: Listed = { codex: ['gpt-6-luna', 'gpt-6-mini'] }) {
  return {
    detect: jest.fn(async () => detected),
    modelIds: jest.fn(async (provider: SubscriptionProvider) => ids[provider] ?? []),
    adoptForAgent: jest.fn(async () => true),
  } satisfies AutoSetupDependencies;
}

const ALL_SIGNED_IN: DetectedSubscription[] = [
  { provider: 'codex', found: true, ready: true },
  { provider: 'claude-subscription', found: true, ready: true },
  { provider: 'antigravity-cli', found: true, ready: false, next: 'check-sign-in' },
];
const ALL_LISTED: Listed = { codex: ['gpt-6-luna'], 'claude-subscription': ['sonnet'], 'antigravity-cli': ['default'] };

const stored = () => loadItem<Model[]>(StorageKey.MODELS, []);
/** A new run, as after the one-minute wait or a restart. */
const later = () => _resetSubscriptionAutoSetupForTests();

beforeEach(async () => {
  later();
  await ensureWorkspaceDirs();
  await saveItem(StorageKey.MODELS, []);
  await clearItem(StorageKey.SUBSCRIPTION_AUTO_SETUP);
});

describe('addDetectedSubscriptionModels', () => {
  it('adds one Codex model when FLUJO has none and Codex is signed in, and gives it to the FLUJO agent', async () => {
    const deps = dependencies();
    const added = await addDetectedSubscriptionModels(deps);
    expect(added).toHaveLength(1);
    expect(await stored()).toEqual([expect.objectContaining({
      id: added[0].id, name: 'gpt-6-luna', displayName: 'Codex (your subscription)',
      provider: 'codex', adapter: 'codex-cli', ApiKey: '',
    })]);
    expect(deps.adoptForAgent).toHaveBeenCalledWith(expect.objectContaining({ id: added[0].id }));
    expect(await loadItem(StorageKey.SUBSCRIPTION_AUTO_SETUP, null)).toEqual({ version: 1, offered: ['codex'] });
  });

  it('adds Claude when Claude Code reports a subscription login a model without a token runs on', async () => {
    const deps = dependencies([ALL_SIGNED_IN[1]], ALL_LISTED);
    const [model] = await addDetectedSubscriptionModels(deps);
    expect(await stored()).toEqual([expect.objectContaining({
      id: model.id, name: 'sonnet', displayName: 'Claude (your subscription)',
      provider: 'claude-subscription', adapter: 'claude-cli', ApiKey: '',
    })]);
    expect(deps.adoptForAgent).toHaveBeenCalledWith(expect.objectContaining({ id: model.id }));
  });

  it('adds Antigravity when agy lists its models on the Google sign-in, leaving agy itself as it is', async () => {
    const deps = dependencies([ALL_SIGNED_IN[2]], ALL_LISTED);
    const [model] = await addDetectedSubscriptionModels(deps);
    expect(deps.modelIds).toHaveBeenCalledWith('antigravity-cli');
    expect(await stored()).toEqual([expect.objectContaining({
      id: model.id, name: 'default', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '',
      inputModalities: ['text'], visionInputCapability: 'unsupported',
    })]);
  });

  it('adds every subscription that works at once and gives the first to the FLUJO agent', async () => {
    const deps = dependencies(ALL_SIGNED_IN, ALL_LISTED);
    const added = await addDetectedSubscriptionModels(deps);
    expect(added.map(model => model.provider)).toEqual(['codex', 'claude-subscription', 'antigravity-cli']);
    expect(await stored()).toHaveLength(3);
    expect(deps.adoptForAgent).toHaveBeenCalledTimes(1);
    expect(deps.adoptForAgent).toHaveBeenCalledWith(expect.objectContaining({ id: added[0].id }));
    expect(await loadItem(StorageKey.SUBSCRIPTION_AUTO_SETUP, null))
      .toEqual({ version: 1, offered: ['codex', 'claude-subscription', 'antigravity-cli'] });
  });

  it('adds nothing for Claude without a usable login, or for agy without a Google sign-in', async () => {
    const deps = dependencies(READY.filter(item => item.provider !== 'codex'), { 'claude-subscription': ['sonnet'] });
    expect(await addDetectedSubscriptionModels(deps)).toEqual([]);
    expect(deps.modelIds).not.toHaveBeenCalledWith('claude-subscription');
    expect(await stored()).toEqual([]);
    expect(await loadItem(StorageKey.SUBSCRIPTION_AUTO_SETUP, null)).toBeNull();
  });

  it('starts agy on its own once per FLUJO start, not again after every wait', async () => {
    const now = jest.spyOn(Date, 'now');
    try {
      now.mockReturnValue(1_000_000);
      const deps = dependencies([ALL_SIGNED_IN[2]], {});
      await addDetectedSubscriptionModels(deps);
      now.mockReturnValue(1_000_000 + 60_001);
      await addDetectedSubscriptionModels(deps);
      expect(deps.detect).toHaveBeenCalledTimes(2);
      expect(deps.modelIds).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
    later();
    expect(await addDetectedSubscriptionModels(dependencies([ALL_SIGNED_IN[2]], ALL_LISTED))).toHaveLength(1);
  });

  it('adds nothing twice', async () => {
    await addDetectedSubscriptionModels(dependencies());
    later();
    expect(await addDetectedSubscriptionModels(dependencies())).toEqual([]);
    expect(await stored()).toHaveLength(1);
  });

  it('shares one run between callers at the same moment', async () => {
    const deps = dependencies();
    const [first, second] = await Promise.all([addDetectedSubscriptionModels(deps), addDetectedSubscriptionModels(deps)]);
    expect(first).toBe(second);
    expect(await stored()).toHaveLength(1);
    expect(deps.detect).toHaveBeenCalledTimes(1);
  });

  it('never brings back a model the person deleted', async () => {
    const [model] = await addDetectedSubscriptionModels(dependencies());
    expect(await modelService.deleteModel(model.id)).toMatchObject({ success: true });
    later();
    const deps = dependencies();
    expect(await addDetectedSubscriptionModels(deps)).toEqual([]);
    expect(await stored()).toEqual([]);
    expect(deps.modelIds).not.toHaveBeenCalledWith('codex');
  });

  it('looks no more once every subscription had its model', async () => {
    await saveItem(StorageKey.SUBSCRIPTION_AUTO_SETUP, { version: 1, offered: ['codex', 'claude-subscription', 'antigravity-cli'] });
    const deps = dependencies(ALL_SIGNED_IN, ALL_LISTED);
    expect(await addDetectedSubscriptionModels(deps)).toEqual([]);
    expect(deps.detect).not.toHaveBeenCalled();
  });

  it('records the subscription before the model exists, so a crash in between cannot bring a deleted model back', async () => {
    let recordWhenAdded: unknown;
    const addModel = modelService.addModel.bind(modelService);
    const spy = jest.spyOn(modelService, 'addModel').mockImplementation(async (model) => {
      recordWhenAdded = await loadItem(StorageKey.SUBSCRIPTION_AUTO_SETUP, null);
      return addModel(model);
    });
    try {
      await addDetectedSubscriptionModels(dependencies());
    } finally {
      spy.mockRestore();
    }
    expect(recordWhenAdded).toEqual({ version: 1, offered: ['codex'] });
  });

  it('takes the record back when the model could not be saved, so a later run tries again', async () => {
    const spy = jest.spyOn(modelService, 'addModel').mockResolvedValue({ success: false, error: 'disk full' });
    try {
      expect(await addDetectedSubscriptionModels(dependencies())).toEqual([]);
    } finally {
      spy.mockRestore();
    }
    expect(await loadItem(StorageKey.SUBSCRIPTION_AUTO_SETUP, null)).toEqual({ version: 1, offered: [] });
    later();
    expect(await addDetectedSubscriptionModels(dependencies())).toHaveLength(1);
  });

  it('adds nothing when the person adds a model while detection runs', async () => {
    const mine: Model = { id: 'mine', name: 'openrouter/auto', displayName: 'Mine', ApiKey: '', provider: 'openrouter', adapter: 'openai-responses' };
    const deps = dependencies();
    deps.detect.mockImplementation(async () => {
      await saveItem(StorageKey.MODELS, [mine]);
      return READY;
    });
    expect(await addDetectedSubscriptionModels(deps)).toEqual([]);
    expect(await stored()).toEqual([mine]);
    expect(await loadItem(StorageKey.SUBSCRIPTION_AUTO_SETUP, null)).toBeNull();
  });

  it('does nothing while any model exists', async () => {
    const mine: Model = { id: 'mine', name: 'openrouter/auto', displayName: 'Mine', ApiKey: '', provider: 'openrouter', adapter: 'openai-responses' };
    await saveItem(StorageKey.MODELS, [mine]);
    const deps = dependencies();
    expect(await addDetectedSubscriptionModels(deps)).toEqual([]);
    expect(await stored()).toEqual([mine]);
    expect(deps.detect).not.toHaveBeenCalled();
    expect(await loadItem(StorageKey.SUBSCRIPTION_AUTO_SETUP, null)).toBeNull();
  });

  it('adds nothing for a Codex login that is not ready', async () => {
    const deps = dependencies([{ provider: 'codex', found: true, ready: false, next: 'not-allowed' }]);
    expect(await addDetectedSubscriptionModels(deps)).toEqual([]);
    expect(deps.modelIds).not.toHaveBeenCalled();
    expect(await stored()).toEqual([]);
  });

  it('tries again later when Codex lists no usable model, and adds it once it does', async () => {
    expect(await addDetectedSubscriptionModels(dependencies(READY, { codex: ['bad id with spaces'] }))).toEqual([]);
    expect(await loadItem(StorageKey.SUBSCRIPTION_AUTO_SETUP, null)).toBeNull();
    later();
    expect(await addDetectedSubscriptionModels(dependencies(READY, { codex: ['gpt-6-luna'] }))).toHaveLength(1);
  });

  it('waits a minute after a run that added nothing, so an empty list stays cheap', async () => {
    const now = jest.spyOn(Date, 'now');
    try {
      now.mockReturnValue(1_000_000);
      const deps = dependencies([]);
      await addDetectedSubscriptionModels(deps);
      await addDetectedSubscriptionModels(deps);
      expect(deps.detect).toHaveBeenCalledTimes(1);
      now.mockReturnValue(1_000_000 + 60_001);
      await addDetectedSubscriptionModels(deps);
      expect(deps.detect).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('never throws, and adds nothing when its record cannot be trusted', async () => {
    expect(await addDetectedSubscriptionModels({ ...dependencies(), detect: async () => { throw new Error('boom'); } })).toEqual([]);
    later();
    await saveItem(StorageKey.SUBSCRIPTION_AUTO_SETUP, { offered: 'codex' });
    expect(await addDetectedSubscriptionModels(dependencies())).toEqual([]);
    expect(await stored()).toEqual([]);
  });

  it('keeps the model when the FLUJO agent cannot take it', async () => {
    const deps = { ...dependencies(), adoptForAgent: jest.fn(async () => { throw new Error('flows unavailable'); }) };
    expect(await addDetectedSubscriptionModels(deps)).toHaveLength(1);
    expect(await stored()).toHaveLength(1);
  });
});

describe('suggestSubscriptionModel', () => {
  it('offers the Codex model for one click without saving it', async () => {
    const suggestion = await suggestSubscriptionModel('codex', dependencies());
    expect(suggestion).toEqual({ model: expect.objectContaining({ name: 'gpt-6-luna', provider: 'codex', adapter: 'codex-cli', ApiKey: '' }) });
    expect(await stored()).toEqual([]);
  });

  it('works after the person deleted the model FLUJO added', async () => {
    await saveItem(StorageKey.SUBSCRIPTION_AUTO_SETUP, { version: 1, offered: ['codex'] });
    expect(await suggestSubscriptionModel('codex', dependencies())).toHaveProperty('model');
  });

  it('says why when there is nothing to add', async () => {
    expect(await suggestSubscriptionModel('claude-subscription', dependencies()))
      .toEqual({ reason: 'not-ready', subscription: READY[1] });
    expect(await suggestSubscriptionModel('codex', dependencies([]))).toEqual({ reason: 'not-ready', subscription: undefined });
    expect(await suggestSubscriptionModel('codex', dependencies(READY, {}))).toEqual({ reason: 'no-model', subscription: READY[0] });
  });

  it('offers the Claude model when Claude Code is signed in to a subscription', async () => {
    expect(await suggestSubscriptionModel('claude-subscription', dependencies(ALL_SIGNED_IN, ALL_LISTED)))
      .toEqual({ model: expect.objectContaining({ name: 'sonnet', provider: 'claude-subscription', adapter: 'claude-cli', ApiKey: '' }) });
  });

  it('checks agy\'s Google sign-in by listing its models, every time the person asks', async () => {
    const deps = dependencies(READY, ALL_LISTED);
    expect(await suggestSubscriptionModel('antigravity-cli', deps)).toHaveProperty('model.provider', 'antigravity-cli');
    expect(await suggestSubscriptionModel('antigravity-cli', deps)).toHaveProperty('model.provider', 'antigravity-cli');
    expect(deps.modelIds).toHaveBeenCalledTimes(2);
    // Not signed in: the wizard step, which offers the sign-in, comes next.
    expect(await suggestSubscriptionModel('antigravity-cli', dependencies(READY, {})))
      .toEqual({ reason: 'not-ready', subscription: READY[2] });
  });
});
