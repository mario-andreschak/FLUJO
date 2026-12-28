import { randomUUID } from 'node:crypto';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';
import {
  isSubscriptionProvider,
  type DetectedSubscription,
  type SubscriptionProvider,
} from '@/shared/types/model/subscriptions';
import { antigravityInputs } from '@/shared/types/model/antigravityInputs';
import { ANTIGRAVITY_CLI_DEFAULT_MODEL } from '@/shared/types/model/provider';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace } from '@/utils/workspace';
import { inspectCodexModelHints } from '@/backend/services/avatar/connectionDiscovery';
import { adoptFirstModelForDefaultAgent } from '@/backend/services/flow/defaultAgent';
import { modelService } from '@/backend/services/model';
import { fetchCodexModels } from './adapters/codexDiscovery';
import { fetchAntigravityCliModels } from './adapters/antigravityCliDiscovery';
import { loadStoredModels } from './storedModels';
import { detectSubscriptions } from './subscriptionDetection';

const log = createLogger('backend/services/model/subscriptionAutoSetup');

/** The Codex model list may start Codex once; it gives up after this long. */
const CODEX_LIST_MS = 30_000;
/** Listing agy's models starts agy, which takes longest when it starts for the first time. */
const ANTIGRAVITY_LIST_MS = 60_000;
/** The Claude model added for a Claude subscription login: the balanced everyday choice. */
const CLAUDE_MODEL = 'sonnet';
/** After a run that added nothing, the next one waits this long, so an empty model list stays cheap to load. */
const RETRY_MS = 60_000;
/**
 * Whether these are signed in shows without anything that could open a page.
 * Antigravity is not among them: only starting agy tells, and agy opens
 * Google's sign-in page by itself when nobody is signed in.
 */
const SAFE_TO_CHECK_ALONE: readonly SubscriptionProvider[] = ['codex', 'claude-subscription'];
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

interface AutoSetupRecord {
  version: 1;
  /** Subscriptions FLUJO added a model for. Such a model that the person deletes is never added again. */
  offered: SubscriptionProvider[];
}

export interface AutoSetupDependencies {
  detect: () => Promise<DetectedSubscription[]>;
  /** The models this subscription offers on this computer, the one to use first; none when it does not work. */
  modelIds: (provider: SubscriptionProvider) => Promise<string[]>;
  adoptForAgent: (model: Model) => Promise<unknown>;
}

function withinTime<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>(resolve => {
    timer = setTimeout(() => resolve(fallback), ms);
    timer.unref?.();
  });
  return Promise.race([work.catch(() => fallback), late]).finally(() => clearTimeout(timer));
}

/** The models Codex lists for this login: from its own recent cache, else from Codex itself. */
async function codexModelIds(): Promise<string[]> {
  const hints = await inspectCodexModelHints();
  if (hints.length) return hints.map(hint => hint.id);
  const listed = await withinTime(fetchCodexModels(), CODEX_LIST_MS, []);
  return listed.map(model => model.id);
}

async function modelIds(provider: SubscriptionProvider): Promise<string[]> {
  if (provider === 'codex') return codexModelIds();
  // Detection already asked Claude Code whether its login works.
  if (provider === 'claude-subscription') return [CLAUDE_MODEL];
  // Listing agy's models starts it with the computer's Google sign-in: a list proves the sign-in works.
  const listed = await withinTime(fetchAntigravityCliModels('', { retrySignIn: true }), ANTIGRAVITY_LIST_MS, []);
  return listed.length ? [ANTIGRAVITY_CLI_DEFAULT_MODEL] : [];
}

const COMPUTER: AutoSetupDependencies = {
  detect: () => detectSubscriptions(),
  modelIds,
  adoptForAgent: adoptFirstModelForDefaultAgent,
};

const MODEL_TEMPLATES: Record<SubscriptionProvider, Omit<Model, 'id' | 'name'>> = {
  codex: {
    displayName: 'Codex (your subscription)',
    description: 'Added by FLUJO because Codex is signed in to ChatGPT on this computer. Runs on your ChatGPT plan through Codex.',
    provider: 'codex',
    adapter: 'codex-cli',
    ApiKey: '',
    baseUrl: '',
    promptTemplate: '',
    supportsTools: true,
  },
  'claude-subscription': {
    displayName: 'Claude (your subscription)',
    description: 'Added by FLUJO because Claude Code is signed in to a Claude subscription on this computer. Runs on that login; '
      + 'a token from `claude setup-token` in this model is used instead when you add one.',
    provider: 'claude-subscription',
    adapter: 'claude-cli',
    ApiKey: '',
    baseUrl: '',
    promptTemplate: '',
    reasoningEffort: 'medium',
    supportsTools: true,
  },
  'antigravity-cli': {
    displayName: 'Antigravity (your Google sign-in)',
    description: 'Added by FLUJO because Antigravity on this computer is signed in to Google. '
      + 'Runs through Google\'s official Antigravity CLI; model availability depends on the account.',
    provider: 'antigravity-cli',
    adapter: 'antigravity-cli',
    ApiKey: '',
    baseUrl: '',
    promptTemplate: '',
    ...antigravityInputs(),
    supportsTools: true,
  },
};

/** Ready subscriptions, and Antigravity, whose Google sign-in only listing agy's models shows. */
function worthTrying(subscription: DetectedSubscription | undefined): subscription is DetectedSubscription {
  return Boolean(subscription?.ready || subscription?.next === 'check-sign-in');
}

async function buildModel(provider: SubscriptionProvider, dependencies: AutoSetupDependencies): Promise<Model | undefined> {
  const ids = await dependencies.modelIds(provider).catch(() => [] as string[]);
  const name = ids.find(id => MODEL_ID.test(id));
  return name ? { id: randomUUID(), name, ...MODEL_TEMPLATES[provider] } : undefined;
}

export type SubscriptionSuggestion =
  | { model: Model }
  | { reason: 'not-ready' | 'no-model'; subscription?: DetectedSubscription };

/**
 * The model FLUJO adds for a subscription that works on this computer, not
 * saved. The wizard's "Use my … subscription" saves it like any wizard model.
 * For Antigravity this lists agy's models, so it can take up to a minute.
 */
export async function suggestSubscriptionModel(
  provider: SubscriptionProvider,
  dependencies: AutoSetupDependencies = COMPUTER,
): Promise<SubscriptionSuggestion> {
  const subscription = (await dependencies.detect()).find(candidate => candidate.provider === provider);
  if (!worthTrying(subscription)) return { reason: 'not-ready', subscription };
  const model = await buildModel(provider, dependencies);
  if (model) return { model };
  // agy listed no models: its Google sign-in is missing, which its wizard step offers.
  return { reason: provider === 'antigravity-cli' ? 'not-ready' : 'no-model', subscription };
}

/** `undefined` when the record cannot be trusted: then nothing is added, so a dismissed model cannot return. */
async function readOffered(): Promise<SubscriptionProvider[] | undefined> {
  const stored = await loadItem<unknown>(StorageKey.SUBSCRIPTION_AUTO_SETUP, null);
  if (stored === null) return [];
  const record = stored as Partial<AutoSetupRecord> | undefined;
  if (record?.version !== 1 || !Array.isArray(record.offered)) return undefined;
  return record.offered.filter(isSubscriptionProvider);
}

async function addModels(dependencies: AutoSetupDependencies): Promise<Model[]> {
  const offered = await readOffered();
  if (!offered) {
    log.warn('The record of subscriptions FLUJO added models for is unreadable; no model is added on its own');
    return [];
  }
  const pending = SAFE_TO_CHECK_ALONE.filter(provider => !offered.includes(provider));
  if (!pending.length) return [];
  if ((await loadStoredModels()).models.length) return [];

  const detected = await dependencies.detect();
  const ready = pending.filter(provider => detected.some(subscription => subscription.provider === provider && subscription.ready));
  const candidates = await Promise.all(ready.map(async provider => ({ provider, model: await buildModel(provider, dependencies) })));
  const added: Model[] = [];
  for (const { provider, model } of candidates) {
    if (!model) continue;
    // Detection can take half a minute: a model the person added meanwhile wins.
    if (!added.length && (await loadStoredModels()).models.length) break;
    // Recorded before the model exists, so a model the person deletes later never comes back.
    await saveItem<AutoSetupRecord>(StorageKey.SUBSCRIPTION_AUTO_SETUP, { version: 1, offered: [...offered, provider] });
    const result = await modelService.addModel(model);
    if (!result.success || !result.model) {
      log.warn(`Could not add a model for the ${provider} subscription found on this computer: ${result.error ?? 'unknown error'}`);
      await saveItem<AutoSetupRecord>(StorageKey.SUBSCRIPTION_AUTO_SETUP, { version: 1, offered });
      continue;
    }
    added.push(result.model);
    offered.push(provider);
  }
  if (!added.length) return added;

  log.info(`Added ${added.length} model(s) for subscriptions signed in on this computer`);
  try {
    await dependencies.adoptForAgent(added[0]);
  } catch (error) {
    log.warn('The FLUJO agent could not adopt the added subscription model; the person can choose it in the agent', error);
  }
  return added;
}

type Runs = Map<string, { running?: Promise<Model[]>; retryAt: number }>;
/** The start of FLUJO and the first page look at the same time, each with a copy of this module of its own. */
const runs = ((globalThis as { __flujoSubscriptionLooks?: Runs }).__flujoSubscriptionLooks ??= new Map());

/**
 * While the workspace has no models, add one for every subscription that is
 * signed in and ready on this computer (#1740). Runs at most once at a time
 * per workspace, never twice for the same subscription (see `offered`), never
 * when any model exists, and never throws. After a run that added nothing the
 * next one waits a minute, so an empty model list stays cheap to load and a
 * login made later is still picked up without a restart. Antigravity waits
 * for the person (see `SAFE_TO_CHECK_ALONE`).
 */
export function addDetectedSubscriptionModels(dependencies: AutoSetupDependencies = COMPUTER): Promise<Model[]> {
  const workspace = getCurrentWorkspace();
  const state = runs.get(workspace);
  if (state?.running) return state.running;
  if (state && Date.now() < state.retryAt) return Promise.resolve([]);
  const running = addModels(dependencies)
    .catch(error => {
      log.warn('Could not add models for the subscriptions on this computer; trying again later', error);
      return [] as Model[];
    })
    .then(added => {
      runs.set(workspace, { retryAt: added.length ? 0 : Date.now() + RETRY_MS });
      return added;
    });
  runs.set(workspace, { running, retryAt: 0 });
  return running;
}

/** Test-only: forget runs and waits. */
export function _resetSubscriptionAutoSetupForTests(): void {
  runs.clear();
}
