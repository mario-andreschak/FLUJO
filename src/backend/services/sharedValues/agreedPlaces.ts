import type { MCPServerConfig } from '@/shared/types/mcp';
import type { SharedValues } from '@/backend/utils/resolveGlobalVars';
import { RefusedError } from '@/shared/refusal';
import { StorageKey } from '@/shared/types/storage';
import { samePlace, valueWaitsText, SHARED_VALUE_WAITS, type ValuePlace, type WaitingValue } from '@/shared/types/valuePlaces';
import { createLogger } from '@/utils/logger';
import { listCollectionItems, loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { isTeamWorkspace, nameOfPerson } from '../accounts/appsForEverybody';
import { currentStarter } from '../accounts/context';
import { maySeeStoredKeys } from '../accounts/workspaceAdminStep';
import { ENDURING_AGENT_COLLECTIONS } from '../enduringAgents/collections';
import type { SavedThings } from './usedPlaces';

const log = createLogger('backend/services/sharedValues/agreedPlaces');

/**
 * In a team, members may point apps and AIs at a shared value they never see. A secret one goes only to places
 * somebody who may see stored keys agreed to: by saving it there, or by answering when somebody else did.
 * Whoever typed the value knows it, so it may also go where they save it, until somebody else types another one.
 */
interface ValueEntry {
  value: string;
  agreed: ValuePlace[];
  chosenByTyper?: ValuePlace[];
  waiting: (ValuePlace & { askedBy?: string; isRefused?: true })[];
  typedBy?: string;
}

interface UsedValue {
  value: string;
  place: ValuePlace;
}

export class SharedValueWaitsError extends RefusedError {
  constructor(value: string, place: ValuePlace) {
    super(valueWaitsText(value, place), 403, SHARED_VALUE_WAITS, { value, name: place.name, address: place.address });
  }
}

const load = () => loadItem<ValueEntry[] | null>(StorageKey.SHARED_VALUE_PLACES, null);
const withPlace = <T extends ValuePlace>(places: T[], place: T) => [...places.filter(known => !samePlace(known, place)), place];
const withoutPlace = <T extends ValuePlace>(places: T[], place: ValuePlace) => places.filter(known => !samePlace(known, place));
const sameUse = (one: UsedValue, other: UsedValue) => one.value === other.value && samePlace(one.place, other.place);

async function savedApps(): Promise<MCPServerConfig[]> {
  const apps = await (await import('../mcp/config')).loadServerConfigs();
  if (!Array.isArray(apps)) throw new Error(apps.error ?? 'The list of apps could not be read');
  return apps;
}

async function usesIn(things: SavedThings, apps: readonly MCPServerConfig[]): Promise<UsedValue[]> {
  const [{ placedTexts, secretsIn }, values] = await Promise.all([import('./usedPlaces'), loadItem<SharedValues>(StorageKey.GLOBAL_ENV_VARS, {})]);
  const uses = await Promise.all(placedTexts(things, apps).map(async ({ text, place }) =>
    [...await secretsIn(text, values)].map(value => ({ value, place }))));
  return uses.flat();
}

/** Everything saved as it was before `after` took the place of `before`. */
async function everythingBefore({ before, after }: { before: SavedThings; after: SavedThings }) {
  const [{ loadStoredModels }, { flowService }] = await Promise.all([import('../model/storedModels'), import('../flow')]);
  const [apps, { models }, agents, flows, automations, grants] = await Promise.all([
    savedApps(), loadStoredModels(), loadItem<Record<string, { name: string; url: string; authToken?: string }>>(StorageKey.A2A_AGENTS, {}),
    flowService.loadFlows(), loadItem<{ executions?: { id: string }[] }>(StorageKey.PLANNED_EXECUTIONS, {}),
    listCollectionItems<{ id: string }>(ENDURING_AGENT_COLLECTIONS.appGrants),
  ]);
  const without = <T, K>(all: readonly T[], changed: readonly T[] = [], keyOf: (thing: T) => K): T[] =>
    all.filter(thing => !changed.some(other => keyOf(other) === keyOf(thing)));
  const idOf = (thing: unknown) => (thing as { id?: string }).id;
  return {
    apps: [...without(apps, after.apps, app => app.name), ...before.apps ?? []],
    models: [...without(models, after.models, idOf), ...before.models ?? []],
    agents: Object.values(agents),
    others: [...without([...flows, ...automations.executions ?? [], ...grants], after.others as { id: string }[] | undefined, idOf), ...before.others ?? []],
  };
}

async function usesNow(): Promise<UsedValue[]> {
  const things = await everythingBefore({ before: {}, after: {} });
  return usesIn(things, things.apps);
}

const agree = (entry: ValueEntry, place: ValuePlace): ValueEntry =>
  ({ ...entry, agreed: withPlace(entry.agreed, place), waiting: withoutPlace(entry.waiting, place) });

/** Changes the entry of each value. The first time, everything in use counts as agreed, except what was `justSaved`. */
function change(next: (entryOf: (value: string) => ValueEntry) => ValueEntry[], justSaved: { before: SavedThings; after: SavedThings } = { before: {}, after: {} }): Promise<void> {
  return runInWriteChain('shared-value-places-change', async () => {
    let entries = await load();
    if (!entries) {
      entries = [];
      const things = await everythingBefore(justSaved);
      for (const use of await usesIn(things, things.apps)) {
        const known: ValueEntry = entries.find(entry => entry.value === use.value) ?? { value: use.value, agreed: [], waiting: [] };
        entries = [...entries.filter(entry => entry !== known), agree(known, use.place)];
      }
    }
    const saved = entries;
    const changed = next(value => saved.find(entry => entry.value === value) ?? { value, agreed: [], waiting: [] });
    await saveItem(StorageKey.SHARED_VALUE_PLACES, [...saved.filter(entry => !changed.some(({ value }) => value === entry.value)), ...changed]);
  });
}

const mayGo = ({ agreed, chosenByTyper = [] }: ValueEntry, place: ValuePlace) => [...agreed, ...chosenByTyper].some(known => samePlace(known, place));

const waitFor = (entry: ValueEntry, place: ValuePlace): ValueEntry => {
  if (mayGo(entry, place) || entry.waiting.some(known => samePlace(known, place))) return entry;
  const askedBy = currentStarter();
  return { ...entry, waiting: [...entry.waiting, { ...place, ...(askedBy ? { askedBy } : {}) }] };
};

const isAgreed = (entries: ValueEntry[] | null, value: string, place: ValuePlace) =>
  entries?.some(entry => entry.value === value && mayGo(entry, place)) === true;

/** Asked before a secret shared value leaves for a place. Without a yes it stays here, and somebody who may see keys is asked. */
export async function assertMayGoTo(value: string, place: ValuePlace): Promise<void> {
  if (!await isTeamWorkspace() || isAgreed(await load(), value, place)) return;
  await change(entryOf => [waitFor(entryOf(value), place)]);
  if (!isAgreed(await load(), value, place)) throw new SharedValueWaitsError(value, place);
}

/**
 * Called when a person saved something, or tries it before saving. Whoever may see stored keys agrees to the places that
 * are new in it; for everybody else they wait. What waits already needs an answer, as long as something uses it.
 */
export async function placesChosen(before: SavedThings, after: SavedThings): Promise<void> {
  if (!await isTeamWorkspace()) return;
  try {
    await askAboutNew(before, after);
  } catch (error) {
    log.warn('Could not look for new places of shared values; they are asked about when a value is about to go there.', error);
  }
}

async function askAboutNew(before: SavedThings, after: SavedThings): Promise<void> {
  const apps = await savedApps();
  const [known, chosen] = [await usesIn(before, apps), await usesIn(after, apps)];
  const added = chosen.filter(use => !known.some(other => sameUse(other, use)));
  const left = known.filter(use => !chosen.some(other => sameUse(other, use)));
  if (added.length + left.length === 0) return;
  const inUse = left.length ? await usesNow() : [];
  const gone = left.filter(use => !inUse.some(other => sameUse(other, use)));
  const [mayAgree, person] = [await maySeeStoredKeys(), currentStarter()];
  const choose = (entry: ValueEntry, { place }: UsedValue): ValueEntry => {
    if (entry.waiting.some(known => samePlace(known, place))) return entry;
    if (mayAgree) return agree(entry, place);
    if (person === undefined || entry.typedBy !== person) return waitFor(entry, place);
    return { ...entry, chosenByTyper: withPlace(entry.chosenByTyper ?? [], place) };
  };
  const withoutGone = (entry: ValueEntry): ValueEntry => ({
    ...entry, waiting: entry.waiting.filter(({ isRefused, ...place }) => isRefused || !gone.some(use => sameUse(use, { value: entry.value, place }))),
  });
  await change(entryOf => [...new Set([...added, ...gone].map(({ value }) => value))]
    .map(value => added.filter(use => use.value === value).reduce(choose, withoutGone(entryOf(value)))), { before, after });
}

/** Called before shared values are saved: a renamed value keeps its places, and a typed one belongs to whoever typed it. */
export async function valuesChanged({ typed = [], renamed = new Map(), removed = [] }: {
  typed?: readonly string[]; renamed?: ReadonlyMap<string, string>; removed?: readonly string[];
}): Promise<void> {
  if (!await isTeamWorkspace()) return;
  const typedBy = currentStarter();
  const typedAnew = (entry: ValueEntry): ValueEntry => {
    if (entry.typedBy === typedBy) return entry;
    const { chosenByTyper = [], typedBy: askedBy, ...rest } = entry;
    const asked = chosenByTyper.filter(place => !mayGo(rest, place)).map(place => ({ ...place, ...(askedBy ? { askedBy } : {}) }));
    return { ...rest, waiting: [...rest.waiting, ...asked], ...(typedBy ? { typedBy } : {}) };
  };
  await change(entryOf => [
    ...[...renamed].map(([value, from]) => ({ ...entryOf(from), value })),
    ...typed.filter(value => !renamed.has(value)).map(value => typedAnew(entryOf(value))),
    ...removed.map(value => ({ value, agreed: [], waiting: [] })),
  ]);
}

/** What waits for a yes, and what got a no. */
export async function waitingValues(): Promise<WaitingValue[]> {
  if (!await isTeamWorkspace()) return [];
  const waiting = (await load() ?? []).flatMap(({ value, waiting }) => waiting.map(place => ({ value, ...place })));
  return Promise.all(waiting.map(async ({ askedBy, ...place }) => {
    const name = await nameOfPerson(askedBy);
    return { ...place, ...(name ? { askedBy: name } : {}) };
  }));
}

/** The answer of somebody who may see stored keys. The caller has checked that. */
export async function answerWaitingValue(value: string, place: Pick<ValuePlace, 'kind' | 'address'>, isYes: boolean): Promise<ValuePlace | undefined> {
  let answered: ValuePlace | undefined;
  await change(entryOf => {
    const entry = entryOf(value);
    const asked = entry.waiting.find(known => samePlace(known, { name: '', ...place }));
    answered = asked;
    if (!asked) return [];
    const { kind, name, address } = asked;
    return [isYes ? agree(entry, { kind, name, address }) : { ...entry, waiting: withPlace(entry.waiting, { ...asked, isRefused: true }) }];
  });
  return answered;
}
