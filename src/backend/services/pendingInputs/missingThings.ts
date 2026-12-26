// What was deleted although automations or agents need it, as matters for the person.
import isEqual from 'lodash/isEqual';
import { listPersonas } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { findUsesOfMissingFlows, needingAnotherFlow, replaceMissingFlow } from '@/backend/services/flow/flowDeletion';
import { shownNameOf } from '@/backend/services/fleet/shownServerName';
import { loadServerConfigs } from '@/backend/services/mcp/config';
import { findAutomationsOfMissingApps, needingAnotherApp, replaceMissingApp } from '@/backend/services/mcp/serverDeletion';
import { agentsInTrash } from '@/backend/services/scheduler/agentsInTrash';
import { currentSharedEditor } from '@/backend/services/sharedItems/guard';
import { goneThing } from '@/backend/services/missing/goneThings';
import type { GoneKind } from '@/shared/types/gone';
import {
  MISSING, matterOfMissing, type Matter, type MatterAnswer, type MatterOptions, type MissingThing,
} from '@/shared/types/chatPage';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';
import { createLogger } from '@/utils/logger';
import type { AnswerOutcome } from './answerPendingInput';

const log = createLogger('backend/services/pendingInputs/missingThings');

type Kind = MissingThing['kind'];

interface Missing extends Pick<MissingThing, 'kind' | 'id' | 'automations' | 'agents'> {
  /** What names each place that needs it, for a person who lets them rest. */
  places: string[];
  /** Agents with memory are only for the person at this computer. */
  onlyHere: boolean;
}

/** The places that rest, by the id of the matter. A place that needs the thing later asks again. */
type AtRest = Record<string, string[]>;

const GONE_KIND = { agent: 'agent', 'agent-with-memory': 'memory', app: 'app' } satisfies Record<Kind, GoneKind>;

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

/** The switched-on automations of each agent with memory that is in the trash. */
async function automationsWithoutTheirAgent(): Promise<Map<string, PlannedExecution[]>> {
  const enabled = (await (await scheduler()).listConfigs()).filter((execution) => execution.enabled);
  return new Map([...await agentsInTrash(enabled)].map((id) => [id, enabled.filter(({ personaId }) => personaId === id)]));
}

async function missingAgentsWithMemory(): Promise<Missing[]> {
  return [...await automationsWithoutTheirAgent()].map(([id, executions]) => ({
    kind: 'agent-with-memory', id, automations: executions.map(({ name }) => name), agents: [],
    places: executions.map((execution) => `automation:${execution.id}`), onlyHere: true,
  }));
}

const byName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name);

/** What can take the place of something that is missing. */
async function othersFor(kind: Kind): Promise<MissingThing['others']> {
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

const allMissing = async (): Promise<Missing[]> => (await Promise.all([missingAgents(), missingAgentsWithMemory(), missingApps()])).flat();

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
  const since = await loadItem<Since>(StorageKey.MISSING_THINGS_SINCE, {});
  const sinceNow: Since = Object.fromEntries(Object.entries(since).filter(([id]) => missing.has(id)));
  const others = new Map<Kind, ReturnType<typeof othersFor>>();
  const matters = await Promise.all(open.map(async ([id, { places: _places, onlyHere: _onlyHere, ...thing }]): Promise<Matter> => {
    const gone = await goneThing(GONE_KIND[thing.kind], thing.id);
    if (!others.has(thing.kind)) others.set(thing.kind, othersFor(thing.kind));
    sinceNow[id] = gone.deletedAt ?? since[id] ?? Date.now();
    const options = { ...thing, others: await others.get(thing.kind)! } satisfies MatterOptions['missing'];
    return {
      id, kind: 'missing', source: 'automation', chat: id, title: gone.name || (thing.kind === 'app' ? thing.id : ''),
      text: `Needed by: ${[...thing.automations, ...thing.agents].join(', ')}`, options,
      actions: [...(options.others.length > 0 ? ['replace'] : []), ...(gone.trashId ? ['bring-back'] : []), 'let-rest'],
      askedAt: sinceNow[id],
    };
  }));
  if (!isEqual(since, sinceNow)) {
    await saveItem(StorageKey.MISSING_THINGS_SINCE, sinceNow).catch((error) => log.warn('Since when something is missing could not be saved. The next look tries again.', error));
  }
  return { matters, onlyHere: new Set(open.flatMap(([id, { onlyHere }]) => onlyHere ? [id] : [])) };
}

export const isAboutMissing = (matterId: string): boolean => matterId.startsWith(`${MISSING}~`);

async function replaceAgentWithMemory(id: string, personaId: string): Promise<string | boolean> {
  const executions = (await automationsWithoutTheirAgent()).get(id);
  if (!executions) return false;
  for (const execution of executions) {
    const { error } = await (await scheduler()).update(execution.id, { personaId, behaviorSlotKey: undefined });
    if (error) return `Could not change automation "${execution.name}": ${error}.`;
  }
  return true;
}

async function replace({ kind, id }: Missing, other: string): Promise<string | boolean> {
  if (kind === 'app') return replaceMissingApp(id, other);
  return kind === 'agent' ? replaceMissingFlow(id, other, await currentSharedEditor()) : replaceAgentWithMemory(id, other);
}

async function bringBack({ kind, id }: Missing): Promise<string | boolean> {
  const { trashId } = await goneThing(GONE_KIND[kind], id);
  if (!trashId) return 'It is no longer in "Recently deleted". Choose another one.';
  const { restoreDeletedEntity } = await import('@/backend/services/trash/entityRestore');
  return Boolean(await restoreDeletedEntity(trashId));
}

/** Answers a matter about something that is missing. `undefined`: it has no such action. */
export async function answerMissing(matterId: string, { action, value }: MatterAnswer, fromThisComputer: boolean): Promise<AnswerOutcome | undefined> {
  const answered: AnswerOutcome = { outcome: 'answered', conversationId: matterId };
  const thing = (await allMissing()).find((missing) => matterOfMissing(missing) === matterId);
  // Nothing is missing any more: the reply to this answer was lost, or somebody else was faster.
  if (!thing) return answered;
  if (thing.onlyHere && !fromThisComputer) {
    return { outcome: 'refused', status: 403, error: 'Only the person at the computer that runs FLUJO can answer this.' };
  }
  if (action === 'let-rest') {
    await changeAtRest((atRest) => ({ ...atRest, [matterId]: thing.places }));
    return answered;
  }
  if (action !== 'bring-back' && (action !== 'replace' || typeof value !== 'string')) return undefined;
  const done = action === 'bring-back' ? await bringBack(thing) : await replace(thing, value as string);
  if (typeof done === 'string') return { outcome: 'refused', status: 409, error: done };
  return done ? answered : { outcome: 'not_waiting' };
}
