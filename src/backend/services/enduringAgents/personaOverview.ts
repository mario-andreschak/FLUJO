import orderBy from 'lodash/orderBy';
import pick from 'lodash/pick';

import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { mattersOfPersonas } from '@/backend/services/pendingInputs/mattersOfPersonas';
import type { MatterViewer } from '@/backend/services/pendingInputs/matterNews';
import { nextStartsOfPersonas, type NextStart } from '@/backend/services/scheduler/nextStarts';
import {
  AGENT_GROUPS,
  type AgentGroup,
  type FirstOf,
  type Persona,
  type PersonaCard,
  type PersonaCardGoal,
  type PersonaOverview,
  type PersonaWorkItem,
} from '@/shared/types/enduringAgent';
import { agentGroups, agentState, isGoalOpen, stuckWork, tasksToCome, workOfNow, type AgentWork } from '@/shared/utils/agentWork';
import { createLogger } from '@/utils/logger';
import { FILES_AT_ONCE_WHEN_SOMEBODY_WAITS, inParallel } from '@/utils/inParallel';
import { wordSearch } from '@/utils/shared/wordSearch';
import { shortTurn } from '@/utils/shortTurn';

import { countAbilities } from './personaComposition';
import { countNotes } from './personaNotes';
import { projectConversations, type PersonaWork } from './personaPresentation';
import { dispatchesToShow } from './personaResults';
import { lastFinishedTask, presentWork, readWork } from './personaWork';
import { activeActivityOf } from './runtimeObservability';
import { countAppGrants, getPersona, getPersonaLease, getRoleVersion, listBehaviorBindings, listPersonaIds } from './store';

const log = createLogger('backend/services/enduringAgents/personaOverview');

/** More would make one card longer than the others beside it. */
const AT_MOST = 2;

interface Known extends AgentWork {
  persona: Persona;
  work: PersonaWork;
  presentation: Awaited<ReturnType<typeof presentWork>>;
  asks: string[];
  groups: AgentGroup[];
}

interface Look {
  asks: ReadonlyMap<string, string[]>;
  starts: ReadonlyMap<string, NextStart>;
  chats: Awaited<ReturnType<typeof openConversationIndex>>;
}

/** Reads all of them, and names those that cannot be read: one broken agent never takes the others with it. */
async function readEach<Item extends { id: string; name?: string }, Value>(
  items: readonly Item[], read: (item: Item) => Promise<Value | null>,
): Promise<{ values: Value[]; unread: PersonaOverview['unread'] }> {
  const values = new Map<string, Value>();
  const unread: PersonaOverview['unread'] = [];
  await inParallel(items, async (item) => {
    await shortTurn();
    try {
      const value = await read(item);
      if (value !== null) values.set(item.id, value);
    } catch (error) {
      log.warn(`Persona ${JSON.stringify(item.id)} cannot be read for the page of all of them.`, error);
      unread.push(pick(item, 'id', 'name'));
    }
  }, FILES_AT_ONCE_WHEN_SOMEBODY_WAITS);
  return { values: items.flatMap(({ id }) => values.get(id) ?? []), unread };
}

async function readState(persona: Persona, { asks }: Look): Promise<Known> {
  const [work, lease, dispatches] = await Promise.all([
    readWork(persona.id, 'open'), getPersonaLease(persona.id), dispatchesToShow(persona.id, new Set()),
  ]);
  const known = {
    persona, work, workItems: work.workItems, asks: asks.get(persona.id) ?? [],
    presentation: await presentWork(persona.id, work, activeActivityOf(lease, work.activities)?.id, dispatches),
  };
  return { ...known, groups: agentGroups(known) };
}

const firstOf = <Item>(items: readonly Item[]): FirstOf<Item> => ({ count: items.length, first: items.slice(0, AT_MOST) });

const cardGoal = ({ id, title, goal }: PersonaWorkItem): PersonaCardGoal[] => (goal ? [{
  id, title, goal: pick(goal, 'state', 'nextRunAt', 'pendingTaskId', 'rounds', 'maxRounds', 'roundsInWindow', 'dailyWindowStartedAt', 'maxRoundsPerDay', 'interventionReason'),
}] : []);

/** What it does next by itself. Nothing while it is paused: then everything waits. */
function nextOf({ persona, groups }: Known, goals: readonly PersonaCardGoal[], { starts }: Look): PersonaCard['next'] {
  if (groups.includes('paused') || persona.lifecycleState === 'error') return undefined;
  const now = Date.now();
  const start = starts.get(persona.id);
  return orderBy([
    ...(start ? [{ kind: 'automation' as const, ...start }] : []),
    ...goals.flatMap(({ id, title, goal: { state, nextRunAt } }) => (
      state === 'active' && nextRunAt !== undefined && nextRunAt > now ? [{ kind: 'goal' as const, id, title, at: nextRunAt }] : []
    )),
  ], 'at')[0];
}

/** The task or the chat it finished last. The chat of a task is the task. */
async function lastOf({ persona, work }: Known, { chats }: Look): Promise<PersonaCard['last']> {
  const task = await lastFinishedTask(persona.id);
  const chat = projectConversations(work).shown.find(({ outcome, origin }) => outcome === 'completed' && origin !== 'assignment');
  const title = chat && chats.get(chat.conversationId)?.title;
  return orderBy([
    ...(task ? [{ kind: 'task' as const, id: task.id, title: task.title, at: task.completedAt ?? task.updatedAt }] : []),
    ...(title ? [{ kind: 'chat' as const, id: chat.conversationId, title, at: chat.occurredAt }] : []),
  ], 'at', 'desc')[0];
}

async function readCard(known: Known, look: Look, apps: number): Promise<PersonaCard> {
  const { persona, workItems, presentation, asks, groups } = known;
  const [role, notes, bindings, last] = await Promise.all([
    getRoleVersion(persona.roleVersionId), countNotes(persona.id), listBehaviorBindings(persona.id), lastOf(known, look),
  ]);
  const { current, task } = workOfNow(presentation);
  const chat = look.chats.get(current?.recordLinks.find(({ kind }) => kind === 'conversation')?.id ?? '');
  const goals = workItems.filter(isGoalOpen).flatMap(cardGoal);
  const stuck = stuckWork(known);
  const next = nextOf(known, goals, look);
  return {
    persona: pick(persona, 'id', 'name', 'mission', 'presentation', 'favorite', 'folder', 'lifecycleState', 'provisioningState'),
    ...(role && role.name !== persona.name ? { role: role.name } : {}),
    state: agentState(known),
    groups,
    asks,
    stuck: firstOf(stuck.map((item) => ({ ...item, goal: goals.find(({ id }) => id === item.id)?.goal }))),
    current,
    ...(chat?.title && !chat.isMemoryUpkeep ? { chatTitle: chat.title } : {}),
    task,
    goals: goals.filter(({ id }) => !stuck.some((item) => item.id === id)),
    ...(next ? { next } : {}),
    toCome: firstOf(tasksToCome(known)),
    ...(last ? { last } : {}),
    counts: { ...notes, apps, abilities: countAbilities(persona, bindings) },
  };
}

/** Who needs the person stands first, then who works, who rests and who is paused; of these the favorites, and then who did something last. */
const inOrder = (agents: readonly Known[]) => orderBy(agents, [
  ({ groups }) => AGENT_GROUPS.indexOf(groups[0]),
  ({ persona }) => !persona.favorite,
  ({ persona, work }) => -(work.activities.find(({ kind }) => kind !== 'maintenance')?.updatedAt ?? persona.createdAt),
  'persona.id',
]);

export interface PersonaOverviewQuery {
  /** Words of the name, of what it is for, or of its folder. */
  query?: string;
  group?: AgentGroup;
  /** How many of them. */
  show: number;
}

/** All agents with memory at one look. How each one stands is read for all of them, and the rest only for those that are shown. */
export async function readPersonaOverview(
  { query = '', group, show }: PersonaOverviewQuery, viewer: Pick<MatterViewer, 'personas'>,
): Promise<PersonaOverview> {
  const [ids, asks, starts, chats] = await Promise.all([
    listPersonaIds(), mattersOfPersonas(viewer), nextStartsOfPersonas(), openConversationIndex(),
  ]);
  const look: Look = { asks, starts, chats };
  const matches = wordSearch(query);
  const personas = await readEach(ids.map((id) => ({ id })), ({ id }) => getPersona(id));
  const found = await readEach(
    personas.values.filter(({ name, mission = '', folder = '' }) => matches(`${name}\n${mission}\n${folder}`)),
    (persona) => readState(persona, look),
  );
  const chosen = inOrder(found.values.filter(({ groups }) => !group || groups.includes(group))).slice(0, show);
  const apps = await countAppGrants();
  const shown = await readEach(
    chosen.map((known) => ({ id: known.persona.id, name: known.persona.name, known })),
    ({ id, known }) => readCard(known, look, apps[id] ?? 0),
  );
  const unread = [...(query.trim() ? [] : personas.unread), ...found.unread];
  return {
    total: ids.length,
    counts: {
      all: found.values.length + unread.length,
      ...Object.fromEntries(AGENT_GROUPS.map((name) => [name, found.values.filter(({ groups }) => groups.includes(name)).length])) as Record<AgentGroup, number>,
    },
    agents: shown.values,
    unread: orderBy([...(group ? [] : unread), ...shown.unread], 'id'),
  };
}
