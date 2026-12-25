/** @jest-environment node */
/**
 * "Disabled" is saved with the chat, so it holds everywhere: for the chat's own AI, for the guests of a second opinion
 * in every round, for a team and for a meeting made from it, whichever page or program asks.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FlowRunInput, FlowRunResult } from '@/backend/execution/flow/runFlow';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';

const LINKED = '550e8400-e29b-41d4-a716-446655440000';
const runFlow = jest.fn<Promise<FlowRunResult>, [FlowRunInput]>();
const teamTurn = jest.fn();

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (input: FlowRunInput) => runFlow(input) }));
jest.mock('@/backend/execution/flow/helperAgents/startHelper', () => ({
  startHelper: (turn: { signal?: AbortSignal }) => new Promise((resolve) => {
    teamTurn(turn);
    turn.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }));
  }),
}));
jest.mock('@/backend/services/fleet/links', () => ({
  getLink: async (machineId: string) => ({ machineId, card: { name: 'Box' }, scopesHeld: ['read', 'models'], scopesGranted: [], pairedAt: '' }),
  linkName: (link: { card: { name: string } }) => link.card.name,
  listLinks: async () => [],
}));
jest.mock('@/backend/services/fleet/client', () => ({
  fleetFetch: jest.fn(),
  fleetJson: async () => ({ models: [{ id: 'm1', name: 'Big Model', callAs: 'model-Big Model' }], agents: [], tools: [] }),
}));

import { NextRequest } from 'next/server';
import { board } from '../ultrateam/fakeFactoryTeam';
import { waitUntil } from '../helpers/waitFor';
import { GET as chatRoute } from '@/app/v1/chat/conversations/[conversationId]/route';
import { PATCH as disableRoute } from '@/app/v1/chat/conversations/[conversationId]/disabled-messages/route';
import { POST as consultRoute } from '@/app/v1/meetings/consult/route';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { withoutDisabledMessages } from '@/backend/execution/flow/disabledMessages';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { COMPACTION_SUMMARY_MARKER } from '@/backend/execution/flow/handlers/summarizingCompaction';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { meetingEngine } from '@/backend/execution/meeting';
import { flowService } from '@/backend/services/flow';
import { registerA2APeer } from '@/backend/services/a2a/peers';
import { getMeeting } from '@/backend/services/meetings/store';
import { modelService } from '@/backend/services/model';
import { stopUltrateam } from '@/backend/services/ultrateam';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';

/** A Flow and a model of this computer, a model of a linked machine and an agent of another program. */
const GUESTS = [
  { name: 'Flow', flowId: 'flow-one' }, { name: 'Model', modelId: 'model-1' },
  { name: 'Machine', fleet: { machineId: LINKED, target: 'model-Big Model', targetKind: 'model' } }, { name: 'Program', a2a: { peerId: 'peer_1' } },
];
const EVERYONE = GUESTS.map((guest) => guest.name).sort();
const TEAM = {
  goal: 'Write the runbook',
  members: [{ name: 'planner', role: 'lead' }, { name: 'builder', role: 'builder' }, { name: 'reviewer', role: 'reviewer' }],
};
/** In every message that is disabled, and in nothing else. */
const WORD = /zanzibar/i;
const SECRET = 'Zanzibar is our secret launch place';
const MESSAGES = [
  { id: 'u-1', role: 'user', content: SECRET },
  { id: 'a-1', role: 'assistant', content: 'Kept answer' },
  { id: 'u-2', role: 'user', content: 'Kept question' },
  { id: 'a-2', role: 'assistant', content: 'On to Zanzibar', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'zanzibar_lookup', arguments: '{}' } }] },
  { id: 't-2', role: 'tool', tool_call_id: 'call-1', content: 'Zanzibar has 1.9 million people' },
  { id: 'u-3', role: 'user', content: 'Kept last word' },
];
const DISABLED = ['u-1', 'a-2'];
const TITLE = buildConversationTitle(SECRET);

let dataDir: string;
/** Each test has a chat of its own, because the log of a chat is also kept in memory. */
let chatId: string;
let teamIds: string[];
/** What each guest was sent, turn by turn. */
let asked: Array<{ name: string; text: string }>;
let failing: Set<string>;
let held: Array<() => void>;
let holding: Set<string>;

const timed = (messages: object[]) => messages.map((message) => ({ timestamp: 1, ...message })) as FlujoChatMessage[];
const chat = (messages: object[], more: Partial<SharedState> = {}): SharedState => ({
  trackingInfo: { executionId: 'e', startTime: 1, nodeExecutionTracker: [] }, createdAt: 1, updatedAt: 1,
  conversationId: chatId, title: TITLE, flowId: 'flow-one', status: 'completed', messages: timed(messages), ...more,
});

/** Saves the chat and forgets it, so what is asked next reads the files. */
async function saveChat(messages: object[] = MESSAGES, more: Partial<SharedState> = {}): Promise<void> {
  await persistConversationState(`conversations/${chatId}` as StorageKey, chat(messages, more));
  FlowExecutor.conversationStates.delete(chatId);
}
const saveLog = (messages: object[]) => appendRawForState(chat(messages), timed(messages).map((message) => ({ type: 'message' as const, message })));
const withoutId = ({ id: _id, ...message }: { id: string }) => message;

async function disable(messageIds: unknown, disabled: unknown = true) {
  const response = await disableRoute(new NextRequest(`http://localhost:4200/v1/chat/conversations/${chatId}/disabled-messages`, {
    method: 'PATCH', headers: { host: 'localhost:4200', 'content-type': 'application/json' }, body: JSON.stringify({ messageIds, disabled }),
  }), { params: Promise.resolve({ conversationId: chatId }) });
  return { status: response.status, body: await response.json() };
}

/** A chat with the messages that have the word disabled, read from its files afterwards. */
async function saveChatWithDisabled(): Promise<void> {
  await saveChat();
  expect(await disable(DISABLED)).toEqual({ status: 200, body: { success: true } });
  FlowExecutor.conversationStates.delete(chatId);
}

async function ask(more: Record<string, unknown> = {}) {
  const response = await consultRoute(new NextRequest('http://localhost:4200/v1/meetings/consult', {
    method: 'POST', headers: { host: 'localhost:4200', 'content-type': 'application/json', 'x-flujo-owner-action': '1' },
    body: JSON.stringify({ conversationId: chatId, autoStart: false, participants: [GUESTS[0]], ...more }),
  }));
  return { status: response.status, body: await response.json() };
}

/** The messages as the page shows them. */
async function shownInThePage(): Promise<FlujoChatMessage[]> {
  const response = await chatRoute(new NextRequest(`http://localhost:4200/v1/chat/conversations/${chatId}`, { headers: { host: 'localhost:4200' } }), { params: Promise.resolve({ conversationId: chatId }) });
  return (await response.json()).messages;
}

/** One round; returns what each guest was sent in it. */
async function round(id: string, direction?: string) {
  const before = asked.length;
  if (direction) await meetingEngine.resume(id, direction);
  await meetingEngine.runToCompletion(id);
  return asked.slice(before).sort((one, other) => one.name.localeCompare(other.name));
}

const names = (turns: Array<{ name: string }>) => turns.map((turn) => turn.name);
const hasTheRest = (text: string) => ['Kept answer', 'Kept question', 'Kept last word'].every((kept) => text.includes(kept));

/** What a file says. The list of chats comes without the line of the chat itself. */
async function textOf(file: string): Promise<string> {
  const text = await fs.readFile(file, 'utf8');
  if (path.basename(file) !== 'conversation-index.json') return text;
  const [, ...lines] = JSON.parse(text) as unknown[][];
  return JSON.stringify(lines.filter(([id]) => id !== chatId));
}

/** Every saved file that has the word, other than those of the chat itself. Looks again when one went away meanwhile: saving still went on. */
async function filesWithTheWord(): Promise<string[]> {
  const files = (await fs.readdir(dataDir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  try {
    const found = await Promise.all(files.map(async (entry) => {
      const file = path.join(entry.parentPath, entry.name);
      return !file.includes(chatId) && WORD.test(await textOf(file)) ? [path.relative(dataDir, file)] : [];
    }));
    return found.flat();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return filesWithTheWord();
  }
}

async function turnOf(name: string, text: string): Promise<string> {
  asked.push({ name, text });
  if (failing.has(name)) throw new Error('The provider is down.');
  if (holding.has(name)) await new Promise<void>((resolve) => { held.push(resolve); });
  return `${name} says yes.`;
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-left-out-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  process.env.FLUJO_PORT = '4200';
  chatId = `chat-${randomUUID()}`;
  board.reset();
  teamTurn.mockReset();
  [teamIds, asked, held] = [[], [], []];
  [failing, holding] = [new Set(), new Set()];
  runFlow.mockReset().mockImplementation(async (input) => {
    const outputText = await turnOf(input.meetingParticipant!.participantName, JSON.stringify([input.title, input.messages]));
    const messages = [...(input.messages ?? []), { id: `answer-${input.meetingTurn!.turnId}`, role: 'assistant', content: outputText, timestamp: 2 }] as FlujoChatMessage[];
    return { status: 'completed', conversationId: input.conversationId!, runId: 'run', outputText, messages, sharedState: { messages } as unknown as SharedState } as FlowRunResult;
  });
  await registerA2APeer({ id: 'peer_1', url: 'http://127.0.0.1:1' }, {
    fetcher: async () => Response.json({ name: 'Safety agent', url: 'http://127.0.0.1:1/a2a', skills: [] }),
  });
  await flowService.saveFlow({
    id: 'flow-one', name: 'flow-one', edges: [],
    nodes: [{ id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { type: 'start', label: 'Start', properties: {} } }],
  });
  await modelService.addModel({ id: 'model-1', name: 'fast', displayName: 'Fast', provider: 'openai', adapter: 'openai', baseUrl: 'http://127.0.0.1:1/v1', ApiKey: 'k' });
});

afterEach(async () => {
  for (const id of teamIds) await stopUltrateam(id).catch(() => undefined);
  FlowExecutor.conversationStates.clear();
  delete process.env.FLUJO_DATA_DIR;
  delete process.env.FLUJO_PORT;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
});

describe('a disabled message', () => {
  it.each([['without a question', {}], ['with one', { ask: 'What did we miss?' }]])('reaches no guest of any kind in any round, no team and no meeting made from it: asked %s', async (_title, question) => {
    await saveChatWithDisabled();
    board.waits.set('planner', [{ reason: 'work', actions: [{ action: 'claim', taskId: 'goal' }] }]);
    for (const name of EVERYONE) if (name !== 'Flow') failing.add(name);
    const answer = await ask({ ...question, participants: GUESTS, ultrateam: TEAM });
    expect(answer).toMatchObject({ status: 201, body: { meeting: { title: 'ask' in question ? 'What did we miss?' : 'Second opinion' } } });
    const { id } = answer.body.meeting;
    teamIds = (await getMeeting(id))!.teamIds!;
    expect(teamIds).toHaveLength(1);
    await waitUntil(() => teamTurn.mock.calls.length > 0);

    const first = await round(id);
    expect(names(first)).toEqual(EVERYONE);
    failing.clear();
    const second = await round(id, 'And now?');
    expect(names(second)).toEqual(EVERYONE);
    await meetingEngine.addParticipant(id, { name: 'Late', flowId: 'flow-one' });
    const third = await round(id, 'And you?');
    await meetingEngine.promoteConsultToMeeting(id, { includeHost: true, autoResume: true, direction: 'All together', maxRounds: 2 });
    const meeting = await round(id);

    // Whoever is asked for the first time, or again after a failed turn, gets the rest of the chat.
    const briefed = [...first, ...second.filter((turn) => turn.name !== 'Flow'), third.find((turn) => turn.name === 'Late')!, meeting.find((turn) => turn.name === 'flow-one')!];
    expect(briefed.map((turn) => hasTheRest(turn.text))).toEqual(briefed.map(() => true));
    expect(names(asked.filter((turn) => WORD.test(turn.text)))).toEqual([]);
    expect(JSON.stringify(teamTurn.mock.calls)).not.toMatch(WORD);
    expect(await filesWithTheWord()).toEqual([]);
  }, 60_000); // Five rounds and a team: 5 to 7 s alone, more on a busy computer.

  it('stays out when the round was stopped and goes on', async () => {
    await saveChatWithDisabled();
    const { id } = (await ask()).body.meeting;
    holding.add('Flow');
    const stopped = meetingEngine.runToCompletion(id);
    await waitUntil(() => held.length === 1);
    const cancelled = meetingEngine.cancel(id);
    held[0]();
    await Promise.all([cancelled, stopped]);
    expect((await getMeeting(id))!.status).toBe('cancelled');
    holding.clear();
    const [again] = await round(id, 'Go on');
    expect(hasTheRest(again.text)).toBe(true);
    expect(names(asked.filter((turn) => WORD.test(turn.text)))).toEqual([]);
  });

  it('that ends the part of the chat the guests read stays out too', async () => {
    await saveChatWithDisabled();
    const { openingPrompt } = (await ask({ upToMessageId: 'a-2' })).body.meeting;
    expect(openingPrompt).toContain('Kept question');
    expect(openingPrompt).not.toMatch(WORD);
    expect(openingPrompt).not.toContain('Kept last word');
  });

  it.each([['nothing is disabled', false], ['another message is', true]])('is not told by the name of a chat that was split off without it, when %s', async (_title, disabled) => {
    await saveChat(MESSAGES.slice(1, 3).map((message) => ({ ...message, disabled: disabled && message.id === 'a-1' })), { title: `${TITLE} (split)` });
    for (const question of [{}, { ask: 'What did we miss?' }]) {
      const { id } = (await ask({ ...question, participants: GUESTS })).body.meeting;
      expect(names(await round(id))).toEqual(EVERYONE);
      expect(JSON.stringify(await getMeeting(id))).not.toMatch(WORD);
    }
    expect(asked).toHaveLength(8);
    expect(names(asked.filter((turn) => WORD.test(turn.text)))).toEqual([]);
  });

  it('goes out when it is not disabled, so that these checks can fail, but the name of the chat never does', async () => {
    await saveChat(MESSAGES, { title: 'Holiday plans' });
    const { id } = (await ask({ participants: GUESTS })).body.meeting;
    const turns = await round(id);
    expect(turns.map((turn) => turn.text.includes(SECRET) && hasTheRest(turn.text))).toEqual(turns.map(() => true));
    expect(JSON.stringify([turns, await getMeeting(id)])).not.toContain('Holiday');
  });

  it.each(['assistant', 'user'])('takes a saved summary of the chat with it, which may retell it; with nothing disabled the guests get the summary (%s)', async (role) => {
    const summary = { id: 's-1', role, content: `${COMPACTION_SUMMARY_MARKER}\n\nThey want to launch in Zanzibar.` };
    await saveLog(MESSAGES.slice(0, 1));
    await saveChat([summary, ...MESSAGES.slice(1, 3)], { title: 'Launch' });
    expect((await ask()).body.meeting.openingPrompt).toContain('launch in Zanzibar');
    await disable(['a-1']);
    const { openingPrompt } = (await ask()).body.meeting;
    expect(openingPrompt).toContain('Kept question');
    expect(openingPrompt).not.toMatch(WORD);
  });
});

describe('switching a message off and on', () => {
  const forTheAi = async () => withoutDisabledMessages((await loadConversationState(chatId))!.messages).map((message) => message.id);
  const marksInThePage = async () => (await shownInThePage()).filter((message) => message.disabled).map((message) => message.id);

  it('is still so after a restart, for the page and for the chat\'s own AI, which never gets a tool result without its call', async () => {
    await saveLog(MESSAGES);
    await saveChatWithDisabled();
    expect(await marksInThePage()).toEqual(DISABLED);
    expect(await forTheAi()).toEqual(['a-1', 'u-2', 'u-3']);

    await disable(['a-2'], false);
    FlowExecutor.conversationStates.delete(chatId);
    expect(await marksInThePage()).toEqual(['u-1']);
    expect(await forTheAi()).toEqual(['a-1', 'u-2', 'a-2', 't-2', 'u-3']);
  });

  it('works for a message that was saved without an id, under the id the page shows', async () => {
    await saveChat([withoutId(MESSAGES[0]), ...MESSAGES.slice(1, 3)]);
    const { id } = (await shownInThePage()).find((message) => message.content === SECRET)!;
    expect((await disable([id])).status).toBe(200);
    FlowExecutor.conversationStates.delete(chatId);
    expect(await marksInThePage()).toEqual([id]);
    expect((await ask()).body.meeting.openingPrompt).not.toMatch(WORD);
  });

  it('works for a message only the page still shows, and does not bring it back to the AI', async () => {
    await saveLog([MESSAGES[0], { id: 'inside', role: 'assistant', content: 'Zanzibar inside', depth: 1 }]);
    await saveChat(MESSAGES.slice(1, 3));
    expect((await disable(['u-1', 'inside'])).status).toBe(200);
    expect(await marksInThePage()).toEqual(expect.arrayContaining(['u-1', 'inside']));
    await disable(['u-1', 'inside'], false);
    expect(await marksInThePage()).toEqual([]);
    expect(await forTheAi()).toEqual(['a-1', 'u-2']);
    expect((await ask()).body.meeting.openingPrompt).not.toMatch(WORD);
  });

  it('counts at once in a chat whose AI is working', async () => {
    await saveChat(MESSAGES, { status: 'running' });
    const running = chat(MESSAGES, { status: 'running' });
    FlowExecutor.conversationStates.set(chatId, running);
    expect((await disable(DISABLED)).status).toBe(200);
    expect(withoutDisabledMessages(running.messages).map((message) => message.id)).toEqual(['a-1', 'u-2', 'u-3']);
  });

  it('says what is wrong with a request it cannot follow', async () => {
    await saveChat();
    expect((await disable('u-1')).status).toBe(400);
    expect((await disable(['u-1'], 'yes')).status).toBe(400);
    expect((await disable(['only-in-another-chat'])).status).toBe(404);
    await saveChat(MESSAGES, { personaTargetId: 'persona_jim' });
    expect(await disable(['u-1'])).toMatchObject({ status: 409, body: { code: 'agent_keeps_its_memory' } });
    chatId = 'gone';
    expect((await disable(['u-1'])).status).toBe(404);
  });
});
