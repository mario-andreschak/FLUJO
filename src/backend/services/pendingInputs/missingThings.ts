// What was deleted although automations or agents need it, whose rights automations miss, and which AIs have a model that is gone, as matters for the person.
import groupBy from 'lodash/groupBy';
import isEqual from 'lodash/isEqual';
import uniq from 'lodash/uniq';
import { peopleOfAutomations } from '@/backend/services/accounts/automationStarter';
import { putBackComposition } from '@/backend/services/enduringAgents/personaFlowRelease';
import { listPersonas } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { findUsesOfMissingFlows, needingAnotherFlow, putBackHelpers, replaceMissingFlow } from '@/backend/services/flow/flowDeletion';
import { shownNameOf } from '@/backend/services/fleet/shownServerName';
import { loadServerConfigs } from '@/backend/services/mcp/config';
import { findGoneModels, putModelBack, switchModel } from '@/backend/services/model/goneModels';
import { findAutomationsOfMissingApps, needingAnotherApp, replaceMissingApp } from '@/backend/services/mcp/serverDeletion';
import { deletedAgentsWithMemory } from '@/backend/services/scheduler/agentsInTrash';
import { readTrashItems, TRASH_RETENTION_MS, type TrashEntry } from '@/backend/services/trash';
import { currentSharedEditor } from '@/backend/services/sharedItems/guard';
import { goneThing } from '@/backend/services/missing/goneThings';
import type { PutBack, Replaced } from '@/backend/services/missing/replaced';
import type { GoneKind, GoneThing } from '@/shared/types/gone';
import {
  MISSING, matterOfMissing, type Matter, type MatterAnswer, type MatterOptions, type ChangedPlaces, type MissingThing,
} from '@/shared/types/chatPage';
import { agentsWithMemoryOf, aisOfAutomation, awaitedAgentWithMemory, isPersonaControlledPlannedExecution, type FlowEventTriggerConfig, type PlannedExecution } from '@/shared/types/plannedExecution';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';
import { stepModelIds } from '@/utils/shared/flowModelBoundary';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace } from '@/utils/workspace';
import type { AnswerOutcome } from './answerPendingInput';

const log = createLogger('backend/services/pendingInputs/missingThings');

type Kind = MissingThing['kind'];

interface Missing extends Pick<MissingThing, 'kind' | 'id' | 'automations' | 'agents' | 'suggested'> {
  /** Of a person or an AI, which are in no trash. */
  name?: string;
  /** Where it is known already: since when, and what can take its place. */
  since?: number;
  others?: MissingThing['others'];
  /** What names each place that needs it, for a person who lets them rest. */
  places: string[];
  /** Agents with memory are only for the person at this computer. */
  onlyHere: boolean;
}

/** What was given another one last. Whoever did it can undo it. */
interface Replacement extends Replaced {
  at: number;
  other: string;
  onlyHere: boolean;
}

/** By the id of the matter, until it is undone or as old as what the trash forgets. */
type Replacements = Record<string, Replacement>;

const readReplacements = () => loadItem<Replacements>(StorageKey.MISSING_THINGS_REPLACED, {});
/** Resolves with whether it is saved. The work itself is done by then, so a full disk does not make it a failure. */
const saveReplacement = async (matterId: string, replacement?: Replacement): Promise<boolean> => {
  const others = Object.entries(await readReplacements()).filter(([id, { at }]) => id !== matterId && at > Date.now() - TRASH_RETENTION_MS);
  try {
    await saveItem(StorageKey.MISSING_THINGS_REPLACED, { ...Object.fromEntries(others), ...(replacement ? { [matterId]: replacement } : {}) });
    return true;
  } catch (error) {
    log.warn('What can be undone could not be saved', error);
    return false;
  }
};

/** The places that rest, by the id of the matter. A place that needs the thing later asks again. */
type AtRest = Record<string, string[]>;

const GONE_KIND = { agent: 'agent', 'agent-with-memory': 'memory', app: 'app' } satisfies Partial<Record<Kind, GoneKind>>;

const isStillHere = (kind: Kind): kind is 'starter' | 'owner' | 'ai' => isPerson(kind) || kind === 'ai';
const isPerson = (kind: Kind): kind is 'starter' | 'owner' => kind === 'starter' || kind === 'owner';

async function scheduler() {
  return (await import('@/backend/services/scheduler')).getSchedulerService();
}

async function missingAgents(): Promise<Missing[]> {
  return (await findUsesOfMissingFlows()).map((usage) => {
    const isAutomation = ({ place }: typeof usage.uses[number]) => place.kind === 'automation';
    const namesOf = (uses: typeof usage.uses) => [...new Set(needingAnotherFlow({ ...usage, uses }))];
    return {
      kind: 'agent', id: usage.flowId,
      automations: namesOf(usage.uses.filter(isAutomation)),
      agents: namesOf(usage.uses.filter((use) => !isAutomation(use))),
      places: usage.uses.map(({ key }) => key),
      onlyHere: usage.uses.some(({ place }) => place.kind.startsWith('persona-') || (place.kind === 'automation' && place.personaControlled)),
    };
  });
}

async function missingApps(): Promise<Missing[]> {
  return [...await findAutomationsOfMissingApps()].map(([id, uses]) => ({
    kind: 'app', id, automations: needingAnotherApp({ serverName: id, uses }), agents: [], places: uses.map(({ key }) => key),
    onlyHere: uses.some(({ place }) => place.kind === 'automation' && place.personaControlled),
  }));
}

/** The switched-on automations that each deleted agent with memory works for or starts. */
async function automationsWithoutTheirAgent(): Promise<Map<string, PlannedExecution[]>> {
  const enabled = (await (await scheduler()).listConfigs()).filter((execution) => execution.enabled);
  return new Map([...await deletedAgentsWithMemory(enabled)].map((id) => [id, enabled.filter((execution) => agentsWithMemoryOf(execution).includes(id))]));
}

async function missingAgentsWithMemory(): Promise<Missing[]> {
  return [...await automationsWithoutTheirAgent()].map(([id, executions]) => ({
    kind: 'agent-with-memory', id, automations: executions.map(({ name }) => name), agents: [],
    places: executions.map((execution) => `automation:${execution.id}`), onlyHere: true,
  }));
}

/** The switched-on automations that wait because their person may not run things here now, together by that person. */
async function automationsWithoutTheirRights(): Promise<Missing[]> {
  const peopleOf = await peopleOfAutomations();
  const waiting = (await (await scheduler()).listConfigs()).flatMap((execution) => {
    const { enabled, personaArchived, personaRetired, startedBy } = execution;
    const mayNotRun = enabled && !personaArchived && !personaRetired ? peopleOf(startedBy).mayNotRun : undefined;
    return mayNotRun ? [{ execution, kind: mayNotRun.who, name: mayNotRun.name, id: mayNotRun.who === 'starter' ? startedBy! : getCurrentWorkspace() }] : [];
  });
  return Object.values(groupBy(waiting, ({ kind, id }) => `${kind}:${id}`)).map((same) => ({
    kind: same[0].kind, id: same[0].id, name: same[0].name,
    automations: same.map(({ execution }) => execution.name), agents: [], places: same.map(({ execution }) => `automation:${execution.id}`),
    onlyHere: same.some(({ execution }) => isPersonaControlledPlannedExecution(execution)),
  }));
}

/** The AIs whose service does not have their model any more, with all that uses them. An AI that nothing uses is chosen in chats. */
async function aisWithoutTheirModel(): Promise<Missing[]> {
  const gone = await findGoneModels();
  if (!gone.length) return [];
  const [flows, executions] = await Promise.all([flowService.loadFlows(), scheduler().then((service) => service.listConfigs())]);
  return gone.map(({ model: { id, name, displayName }, since, others, suggested }) => {
    const agents = flows.filter(({ nodes }) => nodes.some(({ type, data }) => stepModelIds(data?.type ?? type, data?.properties).includes(id)));
    const automations = executions.filter((execution) => execution.enabled && aisOfAutomation(execution).includes(id));
    return {
      kind: 'ai', id, name: displayName || name, since, others, suggested, onlyHere: false,
      automations: automations.map((execution) => execution.name), agents: agents.map((flow) => flow.name),
      places: [`ai:${id}:${name}`, ...agents.map((flow) => `agent:${flow.id}`), ...automations.map((execution) => `automation:${execution.id}`)],
    };
  });
}

const byName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name);

/** What can take the place of something that is missing. */
async function othersFor(kind: Kind): Promise<MissingThing['others']> {
  if (isStillHere(kind)) return [];
  if (kind === 'app') {
    const configs = await loadServerConfigs();
    const on = Array.isArray(configs) ? configs.filter(({ disabled }) => !disabled) : [];
    return (await Promise.all(on.map(async ({ name }) => ({ id: name, name: await shownNameOf(name) })))).sort(byName);
  }
  if (kind === 'agent-with-memory') return (await listPersonas()).map(({ id, name }) => ({ id, name })).sort(byName);
  return agentsToChoose(await flowService.loadFlows()).map(({ id, name }) => ({ id, name })).sort(byName);
}

const readAtRest = () => loadItem<AtRest>(StorageKey.MISSING_THINGS_AT_REST, {});
const changeAtRest = (change: (atRest: AtRest) => AtRest) => runInWriteChain(StorageKey.MISSING_THINGS_AT_REST, async () =>
  saveItem(StorageKey.MISSING_THINGS_AT_REST, change(await readAtRest())));

const allMissing = async (): Promise<Missing[]> => (await Promise.all([
  missingAgents(), missingAgentsWithMemory(), missingApps(), automationsWithoutTheirRights(), aisWithoutTheirModel(),
])).flat();

/** What it is called, and since when it is gone and where it can come back from, as far as FLUJO still knows. */
const goneAs = async ({ kind, id, name }: Pick<Missing, 'kind' | 'id' | 'name'>, trash?: readonly TrashEntry[]): Promise<Omit<GoneThing, 'kind' | 'id'>> =>
  isStillHere(kind) ? { name: name ?? '' } : goneThing(GONE_KIND[kind], id, trash);

/** Since when each thing is missing. The trash forgets that after a while, and never knew it of what was not deleted here. */
type Since = Record<string, number>;

/** One matter for each thing that is missing. */
export async function missingMatters(): Promise<{ matters: Matter[]; onlyHere: ReadonlySet<string> }> {
  const missing = new Map((await allMissing()).map((thing) => [matterOfMissing(thing), thing]));
  const atRest = await readAtRest();
  if (Object.keys(atRest).some((id) => !missing.has(id))) {
    await changeAtRest((before) => Object.fromEntries(Object.entries(before).filter(([id]) => missing.has(id))));
  }
  const open = [...missing].filter(([id, { places }]) => !places.every((place) => atRest[id]?.includes(place)));
  const trash = open.length ? await readTrashItems() : [];
  const since = await loadItem<Since>(StorageKey.MISSING_THINGS_SINCE, {});
  const sinceNow: Since = Object.fromEntries(Object.entries(since).filter(([id]) => missing.has(id)));
  const others = new Map<Kind, ReturnType<typeof othersFor>>();
  const matters = await Promise.all(open.map(async ([id, { places: _places, onlyHere: _onlyHere, name, since: knownSince, others: known, ...thing }]): Promise<Matter> => {
    const gone = await goneAs({ ...thing, name }, trash);
    if (!others.has(thing.kind)) others.set(thing.kind, othersFor(thing.kind));
    sinceNow[id] = knownSince ?? gone.deletedAt ?? since[id] ?? Date.now();
    const options = { ...thing, others: known ?? await others.get(thing.kind)! } satisfies MatterOptions['missing'];
    return {
      id, kind: 'missing', source: 'automation', chat: id, title: gone.name || (thing.kind === 'app' ? thing.id : ''),
      text: thing.automations.length + thing.agents.length > 0 ? `Needed by: ${[...thing.automations, ...thing.agents].join(', ')}` : '', options,
      actions: [
        ...(thing.kind === 'starter' ? ['take-over'] : []), ...(options.others.length > 0 ? ['replace'] : []),
        ...(gone.trashId ? ['bring-back'] : []), 'let-rest',
      ],
      askedAt: sinceNow[id],
    };
  }));
  if (!isEqual(since, sinceNow)) {
    await saveItem(StorageKey.MISSING_THINGS_SINCE, sinceNow).catch((error) => log.warn('Since when something is missing could not be saved. The next look tries again.', error));
  }
  return { matters, onlyHere: new Set(open.flatMap(([id, { onlyHere }]) => onlyHere ? [id] : [])) };
}

export const isAboutMissing = (matterId: string): boolean => matterId.startsWith(`${MISSING}~`);

async function replaceAgentWithMemory(id: string, personaId: string): Promise<Replaced | undefined> {
  const executions = (await automationsWithoutTheirAgent()).get(id);
  if (!executions) return undefined;
  const replaced: Replaced = { automations: [], agents: [], putBack: [] };
  if (!(await listPersonas()).some((persona) => persona.id === personaId)) return { ...replaced, error: 'The chosen agent is not here any more. Choose another one.' };
  for (const execution of executions) {
    const { execution: changed, error } = await (await scheduler()).update(execution.id, {
      ...(execution.personaId === id ? { personaId, behaviorSlotKey: undefined } : {}),
      ...(awaitedAgentWithMemory(execution) === id ? { trigger: { ...execution.trigger, source: { personaId } } as FlowEventTriggerConfig } : {}),
    });
    if (error) return { ...replaced, error: `Could not change automation "${execution.name}": ${error}.` };
    replaced.automations.push(execution.name);
    if (changed) replaced.putBack.push({ kind: 'automation', id: execution.id, name: execution.name, before: execution, changed });
  }
  return replaced;
}

async function switchAi(id: string, other: string): Promise<Replaced | undefined> {
  const gone = (await findGoneModels()).find(({ model }) => model.id === id);
  if (!gone) return undefined;
  const name = gone.model.displayName || gone.model.name;
  const switched = await switchModel(gone.model, other);
  return 'error' in switched ? { automations: [], agents: [], putBack: [], error: switched.error }
    : { automations: [], agents: [], ais: [name], putBack: [{ kind: 'ai', id, name, ...switched }] };
}

const isMissing = async (matterId: string) => (await allMissing()).find((missing) => matterOfMissing(missing) === matterId);

async function giveAnother({ kind, id }: Missing, other: string): Promise<Replaced | undefined> {
  if (kind === 'app') return replaceMissingApp(id, other);
  if (kind === 'ai') return switchAi(id, other);
  return kind === 'agent' ? replaceMissingFlow(id, other, await currentSharedEditor()) : replaceAgentWithMemory(id, other);
}

const changedBy = ({ automations, agents, ais }: ChangedPlaces): { changed?: ChangedPlaces } =>
  automations.length + agents.length + (ais?.length ?? 0) > 0 ? { changed: { automations, agents, ...(ais ? { ais } : {}) } } : {};

/** What an earlier try with the same one changed before it had to stop belongs to it. */
const replace = (thing: Missing, other: string): Promise<AnswerOutcome> => runInWriteChain(StorageKey.MISSING_THINGS_REPLACED, async () => {
  const matterId = matterOfMissing(thing);
  const now = await giveAnother(thing, other);
  if (!now) return { outcome: 'not_waiting' };
  const { [matterId]: before } = await readReplacements();
  const [first, ...rest] = before?.error && before.other === other ? [before, now] : [now];
  const whole = rest.reduce<Replaced>((all, { automations, agents, putBack }) => ({
    automations: uniq([...all.automations, ...automations]), agents: uniq([...all.agents, ...agents]), putBack: [...all.putBack, ...putBack],
  }), first);
  const canBeUndone = whole.putBack.length > 0 && await saveReplacement(matterId, { ...whole, at: Date.now(), other, onlyHere: thing.onlyHere, error: now.error });
  return now.error ? { outcome: 'refused', status: 409, error: now.error } : { outcome: 'answered', conversationId: matterId, ...(canBeUndone ? changedBy(whole) : {}) };
});

const onlyAtTheComputer: AnswerOutcome = { outcome: 'refused', status: 403, error: 'Only the person at the computer that runs FLUJO can answer this.' };

/** `false`: somebody changed it since, and that stays. It throws when it did not work now. */
async function putOneBack(change: PutBack): Promise<boolean> {
  switch (change.kind) {
    case 'automation': return (await scheduler()).putBack(change.before, change.changed);
    case 'memory': return putBackComposition(change);
    case 'agent': return putBackHelpers(change, await currentSharedEditor());
    case 'ai': return putModelBack(change.id, change);
  }
}

/** Undoes it in the opposite order. What somebody changed since stays as it is. */
const putBack = (matterId: string, fromThisComputer: boolean): Promise<AnswerOutcome> => runInWriteChain(StorageKey.MISSING_THINGS_REPLACED, async () => {
  const { [matterId]: replacement } = await readReplacements();
  // The reply to the first Undo was lost: what needs the thing misses it again.
  if (!replacement) return await isMissing(matterId) ? { outcome: 'answered', conversationId: matterId } : { outcome: 'not_waiting' };
  if (replacement.onlyHere && !fromThisComputer) return onlyAtTheComputer;
  const kept: PutBack[] = [];
  const failed: string[] = [];
  for (const entry of replacement.putBack.toReversed()) {
    const isBack = await putOneBack(entry).catch((error: unknown) => {
      log.warn('Something could not be given back what it worked with before', { matterId, name: entry.name, error });
      failed.push(entry.name);
      return false;
    });
    if (!isBack) kept.unshift(entry);
  }
  await saveReplacement(matterId, failed.length ? { ...replacement, putBack: kept } : undefined);
  if (failed.length) {
    return { outcome: 'refused', status: 503, error: `Not undone yet: ${failed.join(', ')}. Try again.` };
  }
  return kept.length
    ? { outcome: 'refused', status: 409, error: `Not undone, because it was changed since: ${kept.map(({ name }) => name).join(', ')}.` }
    : { outcome: 'answered', conversationId: matterId };
});

/** From now on they have the rights of the person who answers. */
async function takeOver({ places }: Missing): Promise<string | boolean> {
  const executions = await (await scheduler()).listConfigs();
  for (const { id, name, enabled } of executions.filter((execution) => places.includes(`automation:${execution.id}`))) {
    const { error } = await (await scheduler()).update(id, { enabled });
    if (error) return `Could not change automation "${name}": ${error}.`;
  }
  return true;
}

async function bringBack({ kind, id }: Missing): Promise<string | boolean> {
  const { trashId } = await goneAs({ kind, id });
  if (!trashId) return 'It is no longer in "Recently deleted". Choose another one.';
  const { restoreDeletedEntity } = await import('@/backend/services/trash/entityRestore');
  return Boolean(await restoreDeletedEntity(trashId));
}

/** Answers a matter about something that is missing. `undefined`: it has no such action. */
export async function answerMissing(matterId: string, { action, value }: MatterAnswer, fromThisComputer: boolean): Promise<AnswerOutcome | undefined> {
  const answered: AnswerOutcome = { outcome: 'answered', conversationId: matterId };
  if (action === 'put-back') return putBack(matterId, fromThisComputer);
  const thing = await isMissing(matterId);
  // Nothing is missing any more: the reply to this answer was lost, or somebody else was faster.
  if (!thing) {
    const earlier = action === 'replace' ? (await readReplacements())[matterId] : undefined;
    return earlier && earlier.other === value ? { ...answered, ...changedBy(earlier) } : answered;
  }
  if (thing.onlyHere && !fromThisComputer) return onlyAtTheComputer;
  if (action === 'let-rest') {
    await changeAtRest((atRest) => ({ ...atRest, [matterId]: thing.places }));
    return answered;
  }
  if (action === 'replace' && typeof value === 'string' && !isPerson(thing.kind)) return replace(thing, value);
  if (action !== 'bring-back' && !(action === 'take-over' && thing.kind === 'starter')) return undefined;
  const done = await (action === 'bring-back' ? bringBack(thing) : takeOver(thing));
  if (typeof done === 'string') return { outcome: 'refused', status: 409, error: done };
  return done ? answered : { outcome: 'not_waiting' };
}
