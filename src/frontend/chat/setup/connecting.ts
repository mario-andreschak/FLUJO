import isEqual from 'lodash/isEqual';
import { v4 as uuid } from 'uuid';
import { buildGuidedModels, type GuidedConnectionKind } from '@/frontend/components/models/connectionWizardCatalog';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { readNdjsonStream } from '@/frontend/utils/ndjsonReader';
import type { Model } from '@/shared/types/model';
import { DEFAULT_FALLBACK_TRIGGERS } from '@/shared/types/model/fallbackPolicy';
import { sameKeyDestination } from '@/shared/types/model/keyDestination';
import { isOwnerCredentialBoundModel } from '@/shared/types/model/model';
import { answersNewChats, canAnswerChats, newChatAiOf } from '@/shared/types/model/newChats';
import { resolveModelAdapter } from '@/shared/types/model/provider';
import type {
  DetectedSubscription,
  SubscriptionDetectionResponse,
  SubscriptionModelSuggestion,
  SubscriptionProvider,
} from '@/shared/types/model/subscriptions';
import { nameOfAi } from './answerers';
import { jsonOf, post } from './http';

export interface KeyValues {
  apiKey: string;
  azureEndpoint?: string;
  azureDeployment?: string;
}

/** The computer FLUJO runs on, which is not always the one the browser runs on. */
export interface SetupComputer {
  canInstall: boolean;
  /** Where the sign-in needs another command than usual. */
  codexLogin?: string;
}

export interface LocalAis {
  /** The program that runs AIs on this computer answers. */
  isRunning: boolean;
  /** Installed here and able to hold the whole context FLUJO works with. */
  names: string[];
}

/** Ways to connect an AI. Each returns the AI that answers from then on. */
export interface Connecting {
  /** The AIs that can answer in a chat, the one for new chats first. A connection that is being saved counts when it is whole. */
  ais(): Promise<Model[]>;
  subscriptions(): Promise<DetectedSubscription[]>;
  /** Nothing when the person has to sign in first. */
  connectSubscription(provider: SubscriptionProvider): Promise<Model | undefined>;
  connectWithKey(kind: GuidedConnectionKind, values: KeyValues): Promise<Model>;
  computer(): Promise<SetupComputer>;
  /** It can take minutes. Asked again meanwhile, it waits for the one that runs. */
  installClaude(): Promise<void>;
  /** Resolves when Antigravity on this computer is signed in to Google. */
  checkGoogleSignIn(): Promise<void>;
  localAis(): Promise<LocalAis>;
  connectLocal(name: string): Promise<Model>;
  /** An AI of several: the first one answers, the next one steps in when it cannot. Made once, however often it is asked for. */
  connectInOrder(models: readonly Model[]): Promise<Model>;
}

const withoutEndSlash = (address = '') => address.replace(/\/+$/, '').toLowerCase();

function isSameConnection(saved: Model, wanted: Model): boolean {
  return saved.provider === wanted.provider
    && resolveModelAdapter(saved.provider, saved.adapter) === resolveModelAdapter(wanted.provider, wanted.adapter)
    && saved.name.trim().toLowerCase() === wanted.name.trim().toLowerCase()
    && (!wanted.ApiKey?.trim() || wanted.provider === 'ollama' || sameKeyDestination(saved, wanted))
    && (wanted.provider !== 'azure' || withoutEndSlash(saved.baseUrl) === withoutEndSlash(wanted.baseUrl));
}

/** `name`, or `name (2)` while another AI has it. */
function freeName(name: string, saved: readonly Model[]): string {
  const taken = new Set(saved.map(model => nameOfAi(model).trim().toLowerCase()));
  let free = name;
  for (let number = 2; taken.has(free.trim().toLowerCase()); number += 1) free = `${name} (${number})`;
  return free;
}

/** The one for everyday work, where a connection brings several AIs and it is not the first. */
const EVERYDAY: Partial<Record<GuidedConnectionKind, string>> = {
  'claude-subscription': 'sonnet',
  'gemini-native': 'gemini-3.8-flash',
};

export async function allModels(): Promise<Model[]> {
  const models = await modelService.tryLoadModels();
  if (!models) throw new Error('The AI models could not be read.');
  return models;
}

/** Antigravity would use a saved key instead of the sign-in the person has just chosen. */
const mustDropKey = (known: Model) => known.provider === 'antigravity-cli' && Boolean(known.ApiKey);

/** Saves the AIs of one connection. One that is there already gets the new key and keeps everything else. */
async function saveAll(wanted: readonly Model[], everyday?: string): Promise<Model> {
  const saved = await allModels();
  const connected: Model[] = [];
  for (const model of wanted) {
    const known = saved.find(candidate => isSameConnection(candidate, model));
    if (known && !model.ApiKey?.trim() && !mustDropKey(known)) {
      connected.push(known);
      continue;
    }
    const answer = known
      ? await modelService.updateModel({ ...known, ApiKey: model.ApiKey })
      : await modelService.addModel({ ...model, displayName: freeName(nameOfAi(model), saved) });
    if (!answer.success || !answer.model) throw new Error(answer.error);
    if (!known) saved.push(answer.model);
    connected.push(answer.model);
  }
  return connected.find(({ name }) => name === everyday) ?? connected[0];
}

async function installClaude(): Promise<void> {
  const answer = await fetch('/api/setup/ai-cli', post({ tool: 'claude' }));
  if (!answer.ok) await jsonOf(answer);
  let result: { success: boolean; error?: string } = { success: false };
  await readNdjsonStream(answer, event => {
    if (event.type === 'result') result = event;
  });
  if (!result.success) throw new Error(result.error);
}

/** The AI a sign-in on this computer brings. Nothing when the person has to sign in first. */
async function modelOfSignIn(provider: SubscriptionProvider): Promise<Model | undefined> {
  const answer = await fetch('/api/model/subscriptions', post({ provider }));
  return answer.status === 409 ? undefined : (await jsonOf<SubscriptionModelSuggestion>(answer)).model;
}

/** Signing in again repairs `ai` and the others of its plan that have no token. It adds nothing. */
export function signingInAgain(ai: Model): Pick<Connecting, 'connectSubscription' | 'connectWithKey'> {
  const adapterOf = (model: Model) => resolveModelAdapter(model.provider, model.adapter);
  return {
    connectSubscription: async provider => await modelOfSignIn(provider) && ai,
    async connectWithKey(_kind, { apiKey }) {
      const signedOut = (await allModels()).filter(model => model.id === ai.id
        || (adapterOf(model) === adapterOf(ai) && !model.ApiKey?.trim() && !isOwnerCredentialBoundModel(model)));
      for (const { id } of signedOut) {
        const answer = await modelService.changeModel(id, { ApiKey: apiKey });
        if (!answer.success) throw new Error(answer.error);
      }
      return ai;
    },
  };
}

export function createConnecting(): Connecting {
  let installing: Promise<void> | undefined;
  let saving: Promise<void> | undefined;
  const save = (...connection: Parameters<typeof saveAll>) => {
    const saved = saveAll(...connection);
    saving = Promise.allSettled([saving, saved]).then(() => undefined);
    return saved;
  };
  return {
    async ais() {
      let models: Model[];
      let before: typeof saving;
      do {
        before = saving;
        await before;
        models = await allModels();
      } while (saving !== before);
      const first = answersNewChats(models, newChatAiOf(await flowService.loadFlows({ refresh: true })));
      return models.filter(model => canAnswerChats(model, models)).sort((left, right) => Number(right === first) - Number(left === first));
    },

    async subscriptions() {
      const answer = await jsonOf<SubscriptionDetectionResponse>(
        await fetch('/api/model/subscriptions', { cache: 'no-store' }),
      );
      return answer.subscriptions.filter(({ found }) => found);
    },

    async connectSubscription(provider) {
      const model = await modelOfSignIn(provider);
      return model && save([model]);
    },

    connectWithKey: (kind, values) => save(buildGuidedModels({ kind, ...values }), EVERYDAY[kind]),

    async computer() {
      const { oneClickInstall, codex } = await jsonOf<{ oneClickInstall: boolean; codex?: { loginCommand?: string } }>(
        await fetch('/api/setup/ai-cli', { cache: 'no-store' }),
      );
      return { canInstall: oneClickInstall, codexLogin: codex?.loginCommand };
    },

    installClaude() {
      installing ??= installClaude().finally(() => { installing = undefined; });
      return installing;
    },

    async checkGoogleSignIn() {
      await modelService.fetchProviderModels('', '', undefined, undefined, 'antigravity-cli', true);
    },

    async localAis() {
      const { ollamaReachable, wholeContext } = await jsonOf<{ ollamaReachable: boolean; wholeContext: string[] }>(
        await fetch('/api/local-models/capability', { cache: 'no-store' }),
      );
      return { isRunning: ollamaReachable, names: wholeContext };
    },

    async connectLocal(name) {
      const { model, contextWindow, url } = await jsonOf<{ model: string; contextWindow: number; url: string }>(
        await fetch('/api/local-models/whole-context', post({ model: name })),
      );
      const [local] = buildGuidedModels({ kind: 'ollama', ollamaModel: model, ollamaUrl: url });
      return save([{ ...local, displayName: name, contextWindow }]);
    },

    async connectInOrder(models) {
      const modelIds = models.map(({ id }) => id);
      const saved = await allModels();
      const same = saved.find(({ fallbackPolicy }) => isEqual(fallbackPolicy?.modelIds, modelIds));
      if (same) return same;
      const answer = await modelService.addModel({
        id: uuid(),
        name: `policy/${uuid()}`,
        displayName: freeName(models.map(nameOfAi).join(' → '), saved),
        ApiKey: '',
        fallbackPolicy: { modelIds, triggers: DEFAULT_FALLBACK_TRIGGERS },
      });
      if (!answer.success || !answer.model) throw new Error(answer.error);
      return answer.model;
    },
  };
}
