import isEqual from 'lodash/isEqual';
import { v4 as uuid } from 'uuid';
import { mayNow } from '@/frontend/access/rights';
import { buildGuidedModels, type GuidedConnectionKind } from '@/frontend/components/models/connectionWizardCatalog';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { readNdjsonStream } from '@/frontend/utils/ndjsonReader';
import { RequestError } from '@/frontend/utils/request';
import type { Refusal } from '@/shared/refusal';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { DEFAULT_FALLBACK_TRIGGERS } from '@/shared/types/model/fallbackPolicy';
import type { ChatGptSignInNow, ChatGptSignInWay } from '@/shared/types/model/chatGptSignIn';
import type { LocalAiCapability, LocalAiLoading } from '@/shared/types/model/localAis';
import { isKeyService, type KeyCheck } from '@/shared/types/model/keyCheck';
import { sameKeyDestination } from '@/shared/types/model/keyDestination';
import { isOwnerCredentialBoundModel } from '@/shared/types/model/model';
import { answersNewChats, canAnswerChats, newChatAiOf } from '@/shared/types/model/newChats';
import { resolveModelAdapter } from '@/shared/types/model/provider';
import {
  isSubscriptionProvider,
  type DetectedSubscription,
  type SubscriptionDetectionResponse,
  type SubscriptionModelSuggestion,
  type SubscriptionProvider,
} from '@/shared/types/model/subscriptions';
import type { CommandStreamEvent } from '@/shared/types/streaming';
import { nameOfAi } from './answerers';
import { signInToChatGpt } from './signInToChatGpt';
import { jsonOf, post } from './http';

export interface KeyValues {
  apiKey: string;
  azureEndpoint?: string;
  azureDeployment?: string;
}

/** The computer FLUJO runs on, which is not always the one the browser runs on. */
export interface SetupComputer {
  /** What its programs call its system, such as `win32`. */
  platform: string;
  /** FLUJO can install a program there with one click. */
  canInstall: boolean;
  hasClaude: boolean;
  /** The command that signs in to Claude Code, as a terminal there finds it. */
  claudeLogin: string;
  isContainer: boolean;
  /** The address of another computer where somebody said Ollama runs. */
  ollamaElsewhere?: string;
  /** Where the sign-in needs another command than usual. */
  codexLogin?: string;
  /** AIs may run through programs of that computer, such as Claude Code. */
  mayUsePrograms: boolean;
  /** They may work with the sign-in there, and this person may sign in. */
  maySignIn: boolean;
}

type InstalledProgram = 'claude' | 'ollama';

/** What a person knows of it who may not use it. */
const OF_OTHERS: SetupComputer = { platform: '', canInstall: false, hasClaude: false, claudeLogin: '', isContainer: false, mayUsePrograms: false, maySignIn: false };

/** Ways to connect an AI. Each returns the AI that answers from then on. */
export interface Connecting {
  /** The AIs that can answer in a chat, the one for new chats first. A connection that is being saved counts when it is whole. */
  ais(): Promise<Model[]>;
  subscriptions(): Promise<DetectedSubscription[]>;
  /** Whether `connectSubscription` would find a sign-in. Saves nothing. */
  isSignedIn(provider: SubscriptionProvider): Promise<boolean>;
  /** Nothing when the person has to sign in first. */
  connectSubscription(provider: SubscriptionProvider): Promise<Model | undefined>;
  /** Signs in to ChatGPT there. `onNow` hears how far it is, until it is over or `signal` ends it. */
  signInToChatGpt(way: ChatGptSignInWay, onNow: (now: ChatGptSignInNow) => void, signal: AbortSignal): Promise<boolean>;
  /** Nothing when the service does not know the key. */
  connectWithKey(kind: GuidedConnectionKind, values: KeyValues): Promise<Model | undefined>;
  computer(): Promise<SetupComputer>;
  /** It can take minutes. Asked again meanwhile, it waits for the one that runs. */
  installClaude(): Promise<void>;
  installOllama(): Promise<void>;
  /** Resolves when Antigravity on this computer is signed in to Google. */
  checkGoogleSignIn(): Promise<void>;
  localAis(): Promise<LocalAiCapability>;
  /** Loads an AI in Ollama, or joins the loading that runs. It goes on when `signal` ends the waiting. */
  loadLocal(name: string, onNow: (now: Omit<LocalAiLoading, 'model'>) => void, signal: AbortSignal): Promise<void>;
  /** Ollama keeps what has arrived. */
  stopLocal(name: string): Promise<void>;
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

export async function allModels(): Promise<Model[]> {
  const models = await modelService.tryLoadModels();
  if (!models) throw new Error('The AI models could not be read.');
  return models;
}

const hasKey = ({ ApiKey }: Model) => Boolean(ApiKey?.trim());

/** It would use its saved key or token instead of the sign-in the person has just chosen. */
const mustDropKey = (known: Model) => isSubscriptionProvider(known.provider) && hasKey(known);

/** The new key or sign-in counts for all AIs that had the same key as `ai`. What could not take it comes into `keepOld`. */
async function replaceKey(ai: Model, ApiKey: string, keepOld: Refusal[]): Promise<Model> {
  const answer = await modelService.changeModel(ai.id, { ApiKey, forSameKey: true });
  if (!answer.success || !answer.model) throw new Error(answer.error);
  if (answer.keptOldKey) keepOld.push(answer.keptOldKey);
  return answer.model;
}

function sayWhoKeepsOld(keepOld: readonly Refusal[]) {
  const names = keepOld.flatMap(({ values }) => [values?.names ?? []].flat().map(String));
  if (names.length) throw new RequestError({ ...keepOld[0], values: { names } }, 200);
}

/**
 * Saves the AIs of one connection, the one for everyday work first. One that is there already gets the new key and keeps
 * everything else.
 */
async function saveAll(wanted: readonly Model[]): Promise<Model> {
  const saved = await allModels();
  const connected: Model[] = [];
  const keepOld: Refusal[] = [];
  for (const model of wanted) {
    const same = saved.filter(candidate => isSameConnection(candidate, model));
    const known = same.find(candidate => hasKey(candidate) === hasKey(model)) ?? same.at(0);
    if (known && isSubscriptionProvider(known.provider)) {
      connected.push(hasKey(model) || hasKey(known) ? await replaceKey(known, model.ApiKey, keepOld) : known);
      continue;
    }
    if (known && !hasKey(model)) {
      connected.push(known);
      continue;
    }
    const answer = known
      ? await modelService.updateModel({ ...known, ApiKey: model.ApiKey })
      : await modelService.addModel({ ...model, displayName: nameOfAi(model) });
    if (!answer.success || !answer.model) throw new Error(answer.error);
    if (!known) saved.push(answer.model);
    connected.push(answer.model);
  }
  sayWhoKeepsOld(keepOld);
  return connected[0];
}

/** Waits for the end of what FLUJO does there. */
async function untilDone(answer: Response, onEvent: (event: CommandStreamEvent) => void = () => undefined): Promise<void> {
  if (!answer.ok) await jsonOf(answer);
  let result: { success: boolean; error?: string } = { success: false };
  await readNdjsonStream(answer, event => {
    if (event.type === 'result') result = event;
    else onEvent(event);
  });
  if (!result.success) throw new Error(result.error);
}

/** The AI a sign-in on this computer brings. Nothing when the person has to sign in first. */
async function modelOfSignIn(provider: SubscriptionProvider): Promise<Model | undefined> {
  const answer = await fetch('/api/model/subscriptions', post({ provider }));
  return answer.status === 409 ? undefined : (await jsonOf<SubscriptionModelSuggestion>(answer)).model;
}

/** What the service says about a key. Nothing where it can only be tried. */
async function checkKey(kind: GuidedConnectionKind, apiKey: string): Promise<KeyCheck | undefined> {
  const [{ provider: service }] = buildGuidedModels({ kind });
  if (!isKeyService(service)) return undefined;
  return jsonOf<KeyCheck>(await fetch('/api/model/key', post({ service, apiKey })));
}

/** Signing in again repairs `ai` and the others of its plan that have the same token or none. It adds nothing. */
export function signingInAgain(ai: Model): Pick<Connecting, 'connectSubscription' | 'connectWithKey'> {
  const adapterOf = (model: Model) => resolveModelAdapter(model.provider, model.adapter);
  return {
    async connectSubscription(provider) {
      if (!await modelOfSignIn(provider)) return undefined;
      const keepOld: Refusal[] = [];
      if (mustDropKey(ai)) await replaceKey(ai, '', keepOld);
      sayWhoKeepsOld(keepOld);
      return ai;
    },
    async connectWithKey(_kind, { apiKey }) {
      const signedOut = (await allModels()).filter(model => model.id !== ai.id
        && adapterOf(model) === adapterOf(ai) && !hasKey(model) && !isOwnerCredentialBoundModel(model));
      const keepOld: Refusal[] = [];
      for (const model of [ai, ...signedOut]) await replaceKey(model, apiKey, keepOld);
      sayWhoKeepsOld(keepOld);
      return ai;
    },
  };
}

export function createConnecting(): Connecting {
  const installing = new Map<InstalledProgram, Promise<void>>();
  const install = (tool: InstalledProgram) => {
    const running = installing.get(tool) ?? fetch('/api/setup/ai-cli', post({ tool })).then(answer => untilDone(answer)).finally(() => installing.delete(tool));
    installing.set(tool, running);
    return running;
  };
  let saving: Promise<void> | undefined;
  const save = (connection: readonly Model[]) => {
    const saved = Promise.resolve(saving).then(() => saveAll(connection));
    saving = saved.then(() => undefined, () => undefined);
    return saved;
  };
  return {
    async ais() {
      let models: Model[];
      let agents: Flow[];
      let before: typeof saving;
      do {
        before = saving;
        await before;
        [models, agents] = await Promise.all([allModels(), flowService.loadFlows({ refresh: true })]);
      } while (saving !== before);
      const first = answersNewChats(models, newChatAiOf(agents));
      return models.filter(model => canAnswerChats(model, models)).sort((left, right) => Number(right === first) - Number(left === first));
    },

    async subscriptions() {
      const answer = await jsonOf<SubscriptionDetectionResponse>(
        await fetch('/api/model/subscriptions', { cache: 'no-store' }),
      );
      return answer.subscriptions.filter(({ found }) => found);
    },

    isSignedIn: async provider => await modelOfSignIn(provider) !== undefined,

    async connectSubscription(provider) {
      const model = await modelOfSignIn(provider);
      return model && save([model]);
    },

    signInToChatGpt,

    async connectWithKey(kind, values) {
      const checked = await checkKey(kind, values.apiKey);
      return checked?.isRefused ? undefined : save(buildGuidedModels({ kind, ...values, offered: checked?.ais }));
    },

    async computer() {
      if (!mayNow('host')) return OF_OTHERS;
      const { platform, oneClickInstall, installMode, codex, claude, access, ollamaElsewhere } = await jsonOf<{
        platform: string;
        oneClickInstall: boolean;
        installMode: string;
        codex: { loginCommand?: string };
        claude: { installed: boolean; loginCommand: string };
        access: { programs: boolean; signIn: boolean };
        ollamaElsewhere?: string;
      }>(await fetch('/api/setup/ai-cli', { cache: 'no-store' }));
      return {
        platform,
        canInstall: oneClickInstall,
        hasClaude: claude.installed,
        claudeLogin: claude.loginCommand,
        isContainer: installMode === 'container',
        ollamaElsewhere,
        codexLogin: codex.loginCommand,
        mayUsePrograms: access.programs,
        maySignIn: access.signIn,
      };
    },

    installClaude: () => install('claude'),
    installOllama: () => install('ollama'),

    async checkGoogleSignIn() {
      await modelService.fetchProviderModels('', '', undefined, undefined, 'antigravity-cli', true);
    },

    async localAis() {
      return jsonOf<LocalAiCapability>(await fetch('/api/local-models/capability', { cache: 'no-store' }));
    },

    async loadLocal(name, onNow, signal) {
      await untilDone(await fetch('/api/local-models/pull', { ...post({ model: name }), signal }), event => {
        if (event.type === 'progress') onNow(event);
      });
    },

    async stopLocal(name) {
      await jsonOf(await fetch('/api/local-models/pull', { ...post({ model: name }), method: 'DELETE' }));
    },

    async connectLocal(name) {
      const { model, contextWindow, passedOnTo, url } = await jsonOf<{ model: string; contextWindow: number; passedOnTo?: string; url: string }>(
        await fetch('/api/local-models/whole-context', post({ model: name })),
      );
      const [local] = buildGuidedModels({ kind: 'ollama', ollamaModel: model, ollamaUrl: url });
      return save([{ ...local, displayName: name, contextWindow, passedOnTo }]);
    },

    async connectInOrder(models) {
      const modelIds = models.map(({ id }) => id);
      const saved = await allModels();
      const same = saved.find(({ fallbackPolicy }) => isEqual(fallbackPolicy?.modelIds, modelIds));
      if (same) return same;
      const answer = await modelService.addModel({
        id: uuid(),
        name: `policy/${uuid()}`,
        displayName: models.map(nameOfAi).join(' → '),
        ApiKey: '',
        fallbackPolicy: { modelIds, triggers: DEFAULT_FALLBACK_TRIGGERS },
      });
      if (!answer.success || !answer.model) throw new Error(answer.error);
      return answer.model;
    },
  };
}
