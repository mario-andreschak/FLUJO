// AIs whose service says that it does not have their model any more. They stand under "Needs you" until they get another one.
import { createHash } from 'node:crypto';
import groupBy from 'lodash/groupBy';
import isEqual from 'lodash/isEqual';
import pick from 'lodash/pick';
import { isModelGone } from '@/shared/noSuchAi';
import { isOwnerCredentialBoundModel, type Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { factsOfListed } from '@/shared/types/model/listedFacts';
import { getProviderProfile, resolveModelAdapter, supportsProviderModelDiscovery } from '@/shared/types/model/provider';
import type { NormalizedModel } from '@/shared/types/model/response';
import { StorageKey } from '@/shared/types/storage';
import { propertyOf } from '@/shared/utils/records';
import { createLogger } from '@/utils/logger';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { bindToCurrentWorkspace, getCurrentWorkspace } from '@/utils/workspace';

const log = createLogger('backend/services/model/goneModels');

const DAY_MS = 24 * 60 * 60 * 1000;
const ANSWER_MS = 60_000;

interface Offered { id: string; name: string }

interface GoneNote {
  /** The model its service does not have. With another name or at another service the note says nothing. */
  name: string;
  service: string;
  since: number;
  /** What the service has instead, the most alike first. */
  others: Offered[];
}

interface ModelNotes {
  gone: Record<string, GoneNote>;
  /** By the name of a model that ChatGPT does not list: the list at which it was asked and answered. */
  asked: Record<string, string>;
}

export interface GoneModel extends Pick<GoneNote, 'since' | 'others'> {
  model: Model;
  /** One of the same family, such as gpt-6.1-terra for gpt-5.6-terra. */
  suggested?: string;
}

/** How an AI was, and what it became. */
export interface ModelSwitch { before: ModelChanges; changed: ModelChanges }

const line = new Map<string, Promise<unknown>>();
const readNotes = async (): Promise<ModelNotes> => ({ gone: {}, asked: {}, ...await loadItem<Partial<ModelNotes>>(StorageKey.GONE_MODELS, {}) });
const changeNotes = (change: (notes: ModelNotes) => ModelNotes): Promise<void> => oneAfterTheOther(line, getCurrentWorkspace(), async () => {
  const before = await readNotes();
  const after = change(before);
  if (!isEqual(before, after)) await saveItem(StorageKey.GONE_MODELS, after);
});

const service = async () => (await import('./index')).modelService;
const serviceOf = ({ provider, adapter, baseUrl }: Model): string => JSON.stringify([provider, adapter ?? '', baseUrl?.trim() ?? '']);
const isAbout = (note: GoneNote | undefined, model: Model): note is GoneNote => note?.name === model.name && note.service === serviceOf(model);

const wordsOf = (name: string): string[] => name.toLowerCase().split(/[^a-z]+/).filter(Boolean);
const isSameFamily = (one: string, other: string): boolean => isEqual(wordsOf(one).toSorted(), wordsOf(other).toSorted());

/** The most alike first, and of those the newest. */
function mostAlikeFirst(name: string, listed: readonly NormalizedModel[]): Offered[] {
  const words = new Set(wordsOf(name));
  const distance = ({ id }: Offered) => {
    const theirs = new Set(wordsOf(id));
    return [...words].filter(word => !theirs.has(word)).length * 100 + [...theirs].filter(word => !words.has(word)).length;
  };
  return listed.filter(({ id }) => id !== name).map(({ id, name: shown }) => ({ id, name: shown || id }))
    .sort((a, b) => distance(a) - distance(b) || b.id.localeCompare(a.id, undefined, { numeric: true }));
}

async function listedFor(model: Model): Promise<NormalizedModel[]> {
  const profile = getProviderProfile(model.provider, model.adapter);
  if (!supportsProviderModelDiscovery(profile, model.baseUrl)) return [];
  return (await service()).fetchProviderModels(model.baseUrl ?? '', model.id, undefined, undefined, profile.id).catch(() => []);
}

/** Of another machine or an outside agent, that one decides which model answers. */
const choosesItsModelHere = (model: Model): boolean =>
  !model.fallbackPolicy && !isOwnerCredentialBoundModel(model) && !['fleet', 'a2a'].includes(resolveModelAdapter(model.provider, model.adapter));

function saysItIsGone(model: Model, error: unknown): boolean {
  const [status, code] = [propertyOf(error, 'status'), propertyOf(error, 'code')];
  return isModelGone(model.name, {
    httpStatus: typeof status === 'number' ? status : undefined,
    code: typeof code === 'string' ? code : undefined,
    message: error instanceof Error ? error.message : undefined,
  });
}

/** Remembers that the service does not have the model, until the AI answers or gets another one. It never fails. */
export async function noteModelAnswer(model: Model, { outcome, error }: { outcome: 'completed' | 'error' | 'cancelled'; error?: unknown }): Promise<void> {
  try {
    const { [model.id]: known } = (await readNotes()).gone;
    if (outcome === 'completed' && known) await changeNotes(({ gone: { [model.id]: _works, ...gone }, ...notes }) => ({ ...notes, gone }));
    if (outcome !== 'error' || !choosesItsModelHere(model) || !saysItIsGone(model, error)) return;
    if (isAbout(known, model) && known.others.length) return;
    const others = mostAlikeFirst(model.name, await listedFor(model));
    const since = isAbout(known, model) ? known.since : Date.now();
    await changeNotes(notes => ({ ...notes, gone: { ...notes.gone, [model.id]: { name: model.name, service: serviceOf(model), since, others } } }));
  } catch (failed) {
    log.warn('Could not remember that a service does not have a model any more.', { modelId: model.id, error: failed });
  }
}

export async function findGoneModels(): Promise<GoneModel[]> {
  const { gone } = await readNotes();
  if (!Object.keys(gone).length) return [];
  return (await (await service()).loadModels()).flatMap(model => {
    const note = gone[model.id];
    if (!isAbout(note, model)) return [];
    return [{ model, since: note.since, others: note.others, suggested: note.others.find(({ id }) => isSameFamily(id, model.name))?.id }];
  });
}

/** `null` removes a field, so that it can also be put back. */
const fieldsOf = (model: Model, fields: string[]): ModelChanges => Object.fromEntries(fields.map(field => [field, propertyOf(model, field) ?? null]));

/** The same connection with another model of its service. Every agent that uses it goes on with that one. */
export async function switchModel({ id, name, displayName, reasoningEffort, ...model }: Model, other: string): Promise<ModelSwitch | { error: string }> {
  const saved = { id, name, displayName, reasoningEffort, ...model };
  const listed = await listedFor(saved);
  const chosen = listed.find(offered => offered.id === other);
  if (listed.length && !chosen) return { error: `"${other}" is not offered any more. Choose another one.` };
  const changes = {
    ...(chosen ? factsOfListed(chosen, true) : { contextWindow: undefined, maxTokens: undefined }),
    name: other,
    ...(displayName === name ? { displayName: other } : {}),
    ...(reasoningEffort && chosen?.reasoningEfforts && !chosen.reasoningEfforts.includes(reasoningEffort) ? { reasoningEffort: undefined } : {}),
  };
  const fields = Object.keys(changes);
  const { success, model: now, error } = await (await service()).changeModel(id, fieldsOf({ ...saved, ...changes }, fields));
  return success && now ? { before: fieldsOf(saved, fields), changed: fieldsOf(now, fields) } : { error: error ?? 'The AI could not be changed.' };
}

/** `false`: somebody changed the AI since, and that stays. */
export async function putModelBack(id: string, { before, changed }: ModelSwitch): Promise<boolean> {
  const models = await service();
  const now = await models.getModel(id);
  if (!now || !isEqual(fieldsOf(now, Object.keys(changed)), changed)) return false;
  const { success, error } = await models.changeModel(id, before);
  if (!success) throw new Error(error);
  return true;
}

const isOnChatGptPlan = (model: Model): boolean =>
  choosesItsModelHere(model) && resolveModelAdapter(model.provider, model.adapter) === 'codex-cli' && !model.ApiKey?.trim() && !model.baseUrl?.trim();

/** Nothing but the answer of the service counts. The call itself notes it. */
async function ask(model: Model): Promise<'works' | 'gone' | 'unknown'> {
  const { getCompletionAdapter } = await import('./adapters');
  try {
    await getCompletionAdapter(model).createCompletion({
      model, apiKey: '', messages: [{ role: 'user', content: 'Answer with OK.' }], temperature: 0, signal: AbortSignal.timeout(ANSWER_MS),
    });
    return 'works';
  } catch (error) {
    return saysItIsGone(model, error) ? 'gone' : 'unknown';
  }
}

/**
 * Finds models that the ChatGPT plan does not have any more before an agent needs one. The list alone proves nothing:
 * some models answer without standing in it. So each one it lacks is asked once, and again when the list is another one.
 */
export async function lookForGoneModels(): Promise<void> {
  const models = (await (await service()).loadModels()).filter(isOnChatGptPlan);
  if (!models.length) return;
  const listed = await listedFor(models[0]);
  if (!listed.length) return;
  const names = new Set(listed.map(({ id }) => id));
  const list = createHash('sha256').update(JSON.stringify([...names].toSorted())).digest('hex');
  const { asked } = await readNotes();
  for (const [name, same] of Object.entries(groupBy(models, model => model.name))) {
    if (names.has(name) || asked[name] === list) continue;
    const answer = await ask(same[0]);
    if (answer === 'unknown') continue;
    if (answer === 'gone') {
      const note = { name, since: Date.now(), others: mostAlikeFirst(name, listed) };
      await changeNotes(notes => ({
        ...notes,
        gone: { ...notes.gone, ...Object.fromEntries(same.map(model => [model.id, { ...note, service: serviceOf(model), since: notes.gone[model.id]?.since ?? note.since }])) },
      }));
    }
    await changeNotes(notes => ({ ...notes, asked: { ...notes.asked, [name]: list } }));
  }
}

const watched = ((globalThis as { __flujoGoneModelWatches?: Set<string> }).__flujoGoneModelWatches ??= new Set());

/** Looks now and once a day. */
export function watchForGoneModels(): void {
  const workspace = getCurrentWorkspace();
  if (watched.has(workspace)) return;
  watched.add(workspace);
  const look = bindToCurrentWorkspace(() => {
    lookForGoneModels().catch(error => log.warn('Could not look for models that are gone. Tomorrow looks again.', error));
  });
  look();
  setInterval(look, DAY_MS).unref();
}
