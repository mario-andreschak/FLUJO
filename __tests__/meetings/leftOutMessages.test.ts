/** @jest-environment node */
/**
 * A message the person disabled in the chat reaches nobody through a second opinion: no guest in any round, no team and
 * no meeting made from it. Only the page knows which ones are disabled, so it names them with the request. When it is
 * not sure that a named message stays out, nobody is asked.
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
const invokeA2APeer = jest.fn<Promise<unknown>, [string, { message: string }]>();
const teamTurn = jest.fn();

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (input: FlowRunInput) => runFlow(input) }));
jest.mock('@/backend/execution/flow/helperAgents/startHelper', () => ({
  startHelper: (turn: { signal?: AbortSignal }) => new Promise((resolve) => {
    teamTurn(turn);
    turn.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }));
  }),
}));
jest.mock('@/backend/services/a2a', () => ({
  getA2APeer: async (id: string) => ({ id, name: 'Safety agent' }),
  invokeA2APeer: (peerId: string, call: { message: string }) => invokeA2APeer(peerId, call),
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
import { POST as consultRoute } from '@/app/v1/meetings/consult/route';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { COMPACTION_SUMMARY_MARKER } from '@/backend/execution/flow/handlers/summarizingCompaction';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { meetingEngine } from '@/backend/execution/meeting';
import { flowService } from '@/backend/services/flow';
import { getMeeting, listMeetings } from '@/backend/services/meetings/store';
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
/** In every message that is left out, and in nothing else. */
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
const LEFT_OUT = ['u-1', 'a-2'];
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

/** Every saved file that has the word, other than those of the chat itself. */
async function filesWithTheWord(): Promise<string[]> {
  const files = (await fs.readdir(dataDir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  const found = await Promise.all(files.map(async (entry) => {
    const file = path.join(entry.parentPath, entry.name);
    return !file.includes(chatId) && WORD.test(await fs.readFile(file, 'utf8')) ? [path.relative(dataDir, file)] : [];
  }));
  return found.flat();
}

async function nobodyWasAsked(answer: Awaited<ReturnType<typeof ask>>, words: RegExp) {
  expect(answer).toEqual({ status: 409, body: { error: expect.stringMatching(/^FLUJO could not make sure that a message you disabled stays out, so nobody was asked\. /) } });
  expect(answer.body.error).toMatch(words);
  expect(await listMeetings()).toEqual([]);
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
  invokeA2APeer.mockReset().mockImplementation(async (_peerId, call) => ({ answer: await turnOf('Program', JSON.stringify(call)), contextId: 'ctx-1', state: 'completed' }));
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

describe('a message that is left out', () => {
  it.each([['without a question', {}], ['with one', { ask: 'What did we miss?' }]])('reaches no guest of any kind in any round, no team and no meeting made from it: asked %s', async (_title, question) => {
    await saveChat();
    board.waits.set('planner', [{ reason: 'work', actions: [{ action: 'claim', taskId: 'goal' }] }]);
    for (const name of EVERYONE) if (name !== 'Flow') failing.add(name);
    const answer = await ask({ ...question, leftOutMessageIds: LEFT_OUT, participants: GUESTS, ultrateam: TEAM });
    expect(answer).toMatchObject({ status: 201, body: { meeting: { title: 'ask' in question ? 'Second opinion: What did we miss?' : 'Second opinion' } } });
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
    const briefed = [...first, ...second.filter((turn) => turn.name !== 'Flow'), third.find((turn) => turn.name === 'Late')!, meeting.find((turn) => turn.name === 'Talk Host')!];
    expect(briefed.map((turn) => hasTheRest(turn.text))).toEqual(briefed.map(() => true));
    expect(names(asked.filter((turn) => WORD.test(turn.text)))).toEqual([]);
    expect(JSON.stringify(teamTurn.mock.calls)).not.toMatch(WORD);
    expect(await filesWithTheWord()).toEqual([]);
  }, 60_000); // Five rounds and a team: 5 to 7 s alone, more on a busy computer.

  it('stays out when the round was stopped and goes on', async () => {
    await saveChat();
    const { id } = (await ask({ leftOutMessageIds: LEFT_OUT })).body.meeting;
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
    await saveChat();
    const { openingPrompt } = (await ask({ upToMessageId: 'a-2', leftOutMessageIds: LEFT_OUT })).body.meeting;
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

  it('goes out when it is not left out, so that these checks can fail, but the name of the chat never does', async () => {
    await saveChat(MESSAGES, { title: 'Holiday plans' });
    const { id } = (await ask({ participants: GUESTS })).body.meeting;
    const turns = await round(id);
    expect(turns.map((turn) => turn.text.includes(SECRET) && hasTheRest(turn.text))).toEqual(turns.map(() => true));
    expect(JSON.stringify([turns, await getMeeting(id)])).not.toContain('Holiday');
  });

  it.each(['assistant', 'user'])('takes a saved summary of the chat with it, which may retell it; with nothing left out the guests get the summary (%s)', async (role) => {
    const summary = { id: 's-1', role, content: `${COMPACTION_SUMMARY_MARKER}\n\nThey want to launch in Zanzibar.` };
    await saveLog(MESSAGES.slice(0, 1));
    await saveChat([summary, ...MESSAGES.slice(1, 3)], { title: 'Launch' });
    const { openingPrompt } = (await ask({ leftOutMessageIds: ['u-1'] })).body.meeting;
    expect(openingPrompt).toContain('Kept question');
    expect(openingPrompt).not.toMatch(WORD);
    expect((await ask()).body.meeting.openingPrompt).toContain('launch in Zanzibar');
    await saveChat([summary, { ...MESSAGES[1], disabled: true }, MESSAGES[2]], { title: 'Launch' });
    expect((await ask()).body.meeting.openingPrompt).not.toMatch(WORD);
  });
});

describe('an id that is not among the saved messages', () => {
  it('asks nobody when nothing here knows it: the page has the message under an id of its own', async () => {
    await saveChat();
    await nobodyWasAsked(await ask({ leftOutMessageIds: ['a-2', 'only-in-the-page'], ultrateam: TEAM }), /Wait until the chat's answer is finished, reload the chat, disable the message again and ask once more\.$/);
  });

  it('asks nobody when the message was saved without an id, so the page got a made-up one', async () => {
    await saveChat([withoutId(MESSAGES[0]), ...MESSAGES.slice(1)]);
    const shown = (await shownInThePage()).find((message) => message.content === SECRET)!;
    expect(shown.id).toBeTruthy();
    await nobodyWasAsked(await ask({ leftOutMessageIds: [shown.id] }), /Send a message in this chat, wait for its answer, reload the chat, /);
  });

  it.each([
    ['under another id', { ...MESSAGES[0], id: 'saved-as' }, /finished, reload the chat, disable every message with that text again/],
    ['without an id', withoutId(MESSAGES[0]), /Send a message in this chat, wait for its answer, reload the chat, disable every message with that text again/],
  ])('asks nobody when the log knows it, but the same text is saved %s', async (_title, saved, words) => {
    await saveLog(MESSAGES.slice(0, 1));
    await saveChat([saved, ...MESSAGES.slice(1, 3)]);
    expect((await shownInThePage()).map((message) => message.id)).toContain('u-1');
    await nobodyWasAsked(await ask({ leftOutMessageIds: ['u-1'] }), words);
  });

  it('asks nobody when the message is a step of an agent inside, and the chat has its text in the result that agent returned', async () => {
    await saveLog([{ id: 'inside', role: 'assistant', content: 'Go to Zanzibar.\n\nSoon.', depth: 1 }]);
    await saveChat([{ id: 'result', role: 'assistant', content: '[Returned result from sub-agent "Scout"]\n\nGo to Zanzibar.\n\nSoon.' }, ...MESSAGES.slice(1, 3)]);
    await nobodyWasAsked(await ask({ leftOutMessageIds: ['inside'] }), /disable every message with that text/);
    expect((await ask({ leftOutMessageIds: ['inside', 'result'] })).status).toBe(201);
  });

  it('asks nobody when the log knows a tool call that is saved under another id, but a call of another tool may share its id', async () => {
    const call = (id: string, name: string) => ({ id, role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name, arguments: '{}' } }] });
    await saveLog([call('a-9', 'zanzibar_lookup')]);
    await saveChat([call('saved-as', 'zanzibar_lookup'), ...MESSAGES.slice(1, 3)]);
    await nobodyWasAsked(await ask({ leftOutMessageIds: ['a-9'] }), /disable every message with that text/);
    await saveChat([call('another', 'read_file'), ...MESSAGES.slice(1, 3)]);
    expect((await ask({ leftOutMessageIds: ['a-9'] })).status).toBe(201);
  });

  it('that has the same text twice is let through once both are disabled', async () => {
    await saveLog(MESSAGES.slice(0, 1));
    await saveChat([{ ...MESSAGES[0], id: 'saved-as' }, ...MESSAGES.slice(1, 3)]);
    const ids = (await shownInThePage()).filter((message) => message.content === SECRET).map((message) => message.id);
    expect(ids).toEqual(['u-1', 'saved-as']);
    const answer = await ask({ leftOutMessageIds: ids });
    expect(answer.status).toBe(201);
    expect(JSON.stringify(answer.body.meeting)).not.toMatch(WORD);
  });

  it('does not stand in the way when the guests never read that message: an earlier one, or a step of an agent inside', async () => {
    await saveLog([MESSAGES[0], { id: 'inside', role: 'assistant', content: 'Zanzibar inside', depth: 1 }]);
    await saveChat(MESSAGES.slice(1, 3));
    expect((await shownInThePage()).map((message) => message.id)).toEqual(expect.arrayContaining(['u-1', 'inside']));
    const answer = await ask({ leftOutMessageIds: ['u-1', 'inside'] });
    expect(answer.status).toBe(201);
    expect(JSON.stringify(answer.body.meeting)).not.toMatch(WORD);
  });
});

it.each([
  ['a text', 'u-1'], ['null', null], ['a number inside', ['u-1', 7]], ['an empty id', ['']],
  ['an id of 257 characters', ['x'.repeat(257)]], ['1,001 ids', Array.from({ length: 1001 }, (_, index) => `m-${index}`)],
])('a list that is %s is refused with the reason, and nobody is asked', async (_title, leftOutMessageIds) => {
  await saveChat();
  expect(await ask({ leftOutMessageIds })).toEqual({
    status: 400, body: { error: 'leftOutMessageIds is a list of at most 1000 message ids, each a text of 1 to 256 characters.' },
  });
  expect(await listMeetings()).toEqual([]);
});
