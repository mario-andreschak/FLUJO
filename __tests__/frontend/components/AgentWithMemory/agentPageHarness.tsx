import React from 'react';
import { act, configure, render, screen } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import AgentWithMemory from '@/frontend/components/AgentWithMemory';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { personasService, type PersonaDetail } from '@/frontend/services/personas';
import { trashService } from '@/frontend/services/trash';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { contradictions, earlierTexts, noteGroups } from '@/backend/services/enduringAgents/noteGroups';
import {
  PERSONA_NOTE_GROUPS, type MemoryItem, type Persona, type PersonaConversationSummary, type PersonaHistory, type PersonaHistoryEntry,
  type PersonaNotes, type PersonaTaskSummary, type PersonaWorkItem,
} from '@/shared/types/enduringAgent';
import { chatsOfNote } from '@/shared/utils/chatsOfNote';
import { wordSearch } from '@/utils/shared/wordSearch';
import type { TrashEntry } from '@/shared/types/trash';
import { withMissing } from '../../../helpers/missingThings';

/** On a busy machine a long list needs more than the second the library waits. The time of the test itself still ends it. */
configure({ asyncUtilTimeout: 30_000 });

/** jsdom has no scrolling. */
Element.prototype.scrollIntoView = () => undefined;

export const agent = (part: Partial<Persona> = {}): Persona => ({
  schemaVersion: 2,
  id: 'ada',
  name: 'Ada',
  mission: 'Answers customer mails.',
  lifecycleState: 'idle',
  provisioningState: 'ready',
  roleVersionId: 'support-v1',
  autonomyLevel: 'propose_overrides',
  interruptionPolicy: 'queue',
  coreMemoryItemIds: [],
  createdAt: 1,
  updatedAt: 1,
  ...part,
} as Persona);

export const note = (part: Partial<MemoryItem> & { id: string }): MemoryItem => ({
  schemaVersion: 2,
  personaId: 'ada',
  kind: 'semantic',
  scope: 'persona',
  content: `Text of ${part.id}`,
  status: 'active',
  confidence: 0.9,
  importance: 0.5,
  trust: 'explicit_user',
  sourceRefs: [{ kind: 'user_statement', id: 'said', observedAt: 1 }],
  createdAt: 1,
  updatedAt: 1,
  ...part,
} as MemoryItem);

export const task = (part: Partial<PersonaTaskSummary> & { id: string }): PersonaTaskSummary => ({
  title: `Task ${part.id}`,
  state: 'ready',
  priority: 'normal',
  blockerTitles: [],
  expectedUpdatedAt: 1,
  ...part,
});

export const workItem = (part: Partial<PersonaWorkItem> & { id: string }): PersonaWorkItem => ({
  schemaVersion: 1,
  personaId: 'ada',
  title: `Task ${part.id}`,
  status: 'open',
  priority: 'normal',
  dependencyIds: [],
  createdAt: 1,
  updatedAt: 1,
  ...part,
} as PersonaWorkItem);

export const goal = (id: string, state: NonNullable<PersonaWorkItem['goal']>['state'] = 'active', part: Partial<PersonaWorkItem> = {}) => workItem({
  id,
  title: `Goal ${id}`,
  goal: {
    state, successCriteria: 'All mails answered', completionPolicy: 'success_criteria', continuationIntervalMs: 900_000,
    maxConsecutiveFailures: 3, maxRoundsPerDay: 48, rounds: 2, consecutiveFailures: 0, dailyWindowStartedAt: 1, roundsInWindow: 1,
  },
  ...part,
});

export const trashEntry = (part: Partial<TrashEntry> = {}): TrashEntry => ({
  id: 'trash-1', kind: 'persona', itemId: 'ada', label: 'Ada', deletedAt: 1, expiresAt: Date.UTC(2027, 0, 20, 12), ...part,
});

export interface AgentParts {
  persona?: Partial<Persona>;
  tasks?: PersonaTaskSummary[];
  presentation?: Partial<PersonaDetail['presentation']>;
  detail?: Partial<Omit<PersonaDetail, 'persona' | 'presentation'>>;
  memoryItems?: MemoryItem[];
  conversations?: PersonaConversationSummary[];
  history?: PersonaHistoryEntry[];
}

export function agentDetail({ persona, tasks = [], presentation, detail }: AgentParts = {}): PersonaDetail {
  return {
    persona: agent(persona),
    roleVersion: {
      schemaVersion: 3, id: 'support-v1', roleDefinitionId: 'support', name: 'Support', version: 1,
      mission: 'Help people.', behaviorSlots: [], createdAt: 1,
    },
    behaviorBindings: [],
    behaviorRevisions: [],
    appGrants: [],
    memory: { toLookAt: 0, latest: [] },
    workItems: tasks.map(({ id, title }) => workItem({ id, title })),
    lease: null,
    runtime: {
      projection: {
        personaId: 'ada', lifecycleState: 'idle',
        mailbox: { queued: 0, ready: 0, delayed: 0, claimed: 0, coalesced: 0, completed: 0, rejected: 0 },
        activities: { running: 0, waiting: 0, terminal: 0 }, active: null, waitingActivityIds: [],
        leaseStatus: 'none', stuck: false, stuckIndicators: [],
      },
      detectedStuckIndicators: [],
      reconciliation: { attempted: false, changed: false, remainingStuck: false },
    },
    presentation: { tasks, current: null, queuedInputCount: 0, ...presentation },
    ...detail,
  } as PersonaDetail;
}

/** The server of the test: what the page reads, changed by what the page does. */
export interface FakeServer extends Required<Pick<AgentParts, 'memoryItems' | 'conversations' | 'history'>> {
  detail: PersonaDetail;
}

function pageOf({ detail, memoryItems }: FakeServer): PersonaDetail {
  const { look, important, remembered } = noteGroups(memoryItems);
  const latest = [...look, ...important, ...remembered].sort((left, right) => right.updatedAt - left.updatedAt).slice(0, 3);
  return { ...detail, memory: { toLookAt: look.length, latest } };
}

function notesOf({ detail, memoryItems }: FakeServer, query: URLSearchParams): PersonaNotes {
  const byId = new Map(memoryItems.map((item) => [item.id, item]));
  const matches = wordSearch(query.get('q') ?? '');
  const groups = noteGroups(memoryItems.filter(({ content }) => matches(content)), detail.persona.coreMemoryItemIds);
  const newest = (id: string | null): MemoryItem | undefined => {
    const next = memoryItems.find(({ supersedes }) => id !== null && supersedes?.includes(id));
    return next ? newest(next.id) : byId.get(id ?? '');
  };
  const opened = newest(query.get('note'));
  return {
    total: memoryItems.length,
    groups: Object.fromEntries(PERSONA_NOTE_GROUPS.map((group) => [group, {
      count: groups[group].length,
      notes: groups[group].slice(0, Number(query.get(group) ?? 50)).map((item) => ({ note: item, contradicts: contradictions(item, byId) })),
    }])) as PersonaNotes['groups'],
    ...(opened ? { opened: { note: opened, chat: chatsOfNote(opened)[0], earlier: earlierTexts(opened, byId) } } : {}),
  };
}

function historyOf({ conversations, history }: FakeServer, query: URLSearchParams): PersonaHistory {
  const found = history.filter(({ kind, outcome, occurredAt }) => (
    (query.get('kind') ?? kind) === kind && (query.get('outcome') ?? outcome) === outcome && occurredAt >= Number(query.get('since') ?? 0)
  ));
  return {
    chats: { count: conversations.length, shown: conversations.slice(0, Number(query.get('chats') ?? 50)) },
    total: history.length,
    kinds: [...new Set(history.map(({ kind }) => kind))],
    outcomes: [...new Set(history.map(({ outcome }) => outcome))],
    count: found.length,
    entries: found.slice(0, Number(query.get('entries') ?? 50)),
  };
}

export function serve(parts: AgentParts = {}): FakeServer {
  const { memoryItems = [], conversations = [], history = [] } = parts;
  const server: FakeServer = { detail: agentDetail(parts), memoryItems, conversations, history };
  jest.spyOn(personasService, 'page').mockImplementation(async () => pageOf(server));
  jest.spyOn(personasService, 'notes').mockImplementation(async (_agent, query) => notesOf(server, new URLSearchParams(query)));
  jest.spyOn(personasService, 'noteCopies').mockResolvedValue([]);
  jest.spyOn(personasService, 'history').mockImplementation(async (_agent, query) => historyOf(server, new URLSearchParams(query)));
  jest.spyOn(personasService, 'executionPreview').mockResolvedValue({
    nativeAbilities: ['recall', 'remember'], apps: [], behaviors: [],
  } as never);
  jest.spyOn(personasService, 'improvements').mockResolvedValue([]);
  jest.spyOn(personasService, 'confirmsByItself').mockResolvedValue(false);
  jest.spyOn(trashService, 'list').mockResolvedValue([]);
  global.fetch = withMissing(jest.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })) as unknown as typeof fetch);
  return server;
}

/** Notes that change on the server of the test the way the real one changes them. */
export function setNote(server: FakeServer, id: string, part: Partial<MemoryItem>) {
  server.memoryItems = server.memoryItems.map((item) => (item.id === id ? { ...item, ...part } : item));
}

export async function openAgent(address = '') {
  window.history.replaceState(null, '', `/personas/ada${address}`);
  const view = render(
    <ThemeProvider theme={createAppTheme('light')}>
      <I18nProvider><AgentWithMemory agentId="ada" /></I18nProvider>
    </ThemeProvider>,
  );
  await act(async () => { await Promise.resolve(); });
  await screen.findByRole('heading', { level: 1, hidden: true });
  return view;
}
