/**
 * A step of a chat runs on a linked machine, and the line breaks, that machine is away, or FLUJO is closed meanwhile.
 * The chat waits, says so, and takes over what was done there. Here one FLUJO is linked with itself, so both sides are real.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ChatSetup } from '@/shared/types/chatPage';
import { matterOfEnd } from '@/shared/types/chatPage';
import { FLEET_ASK_METADATA } from '@/shared/fleetModels';
import { FLEET_HEADERS } from '@/shared/types/fleet';
import type { Flow } from '@/shared/types/flow';
import type { StorageKey } from '@/shared/types/storage';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(60_000);

const BOX = `m_${'b'.repeat(26)}`;

/** The line to the machine. */
const line = {
  isOut: false,
  asked: [] as Array<{ id: string; input?: unknown }>,
  stopped: [] as string[],
  open: new Set<AbortController>(),
  goOut() {
    this.isOut = true;
    for (const one of this.open) one.abort();
  },
};
const notThere = () => new Response(
  JSON.stringify({ error: { message: 'Box cannot be reached right now.', type: 'fleet_error', code: 'PEER_UNREACHABLE', undelivered: true } }), { status: 502 });

let server: RealChatServer;

async function there(path: string, init: { method?: string; body?: BodyInit | null; signal?: AbortSignal | null }): Promise<Response> {
  const { mintFleetInternalToken } = server.part<typeof import('@/backend/services/fleet/internalAuth')>('backend/services/fleet/internalAuth');
  return fetch(path, { ...init, headers: { 'Content-Type': 'application/json', [FLEET_HEADERS.internal]: await mintFleetInternalToken(BOX, ['models']) } });
}

async function mockAsk(init: RequestInit): Promise<Response> {
  if (line.isOut) return notThere();
  const { metadata, input } = JSON.parse(String(init.body)) as { metadata: Record<string, string>; input?: unknown };
  line.asked.push({ id: metadata[FLEET_ASK_METADATA], input });
  const breaks = new AbortController();
  line.open.add(breaks);
  return there('/v1/responses', { ...init, signal: AbortSignal.any([breaks.signal, ...(init.signal ? [init.signal] : [])]) });
}

async function mockTell(path: string, init: { method?: string; body?: string } = {}): Promise<Response> {
  if (line.isOut) {
    const { FleetError } = server.part<typeof import('@/backend/services/fleet/errors')>('backend/services/fleet/errors');
    throw FleetError.of('PEER_UNREACHABLE', 'Box cannot be reached right now.', { undelivered: true });
  }
  if (path === '/v1/responses') return mockAsk(init);
  if (path.endsWith('/cancel')) line.stopped.push(path.split('/')[3]);
  return there(path, init);
}

jest.mock('@/backend/services/a2a/client', () => ({ ...jest.requireActual('@/backend/services/a2a/client'), tryAgainMs: () => 20 }));
jest.mock('@/backend/services/fleet/localOrigin', () => ({ ...jest.requireActual('@/backend/services/fleet/localOrigin'), localOrigin: () => 'http://127.0.0.1:1' }));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'), patientFetch: (_url: string, init: RequestInit) => mockAsk(init),
}));
jest.mock('@/backend/services/fleet/client', () => ({
  ...jest.requireActual('@/backend/services/fleet/client'),
  fleetFetch: (_machine: string, path: string, init?: { method?: string; body?: string }) => mockTell(path, init),
  fleetJson: async () => ({ models: [], agents: [{ id: 'agent', name: 'Agent', callAs: 'flow-Agent' }], tools: [] }),
}));

const node = (id: string, type: string, properties: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
const agentOf = (id: string, steps: Array<[string, string]>): Flow => ({
  id, name: id,
  nodes: [node('start', 'start'), ...steps.map(([step, model]) => node(step, 'process', { boundModel: model, promptTemplate: `You are ${step}.` }))],
  edges: steps.map(([step], index) => ({ id: `to-${step}`, source: index ? steps[index - 1][0] : 'start', target: step, data: { edgeType: 'standard' } })),
} as unknown as Flow);
const askingAgent = (id: string): Flow => {
  const agent = agentOf(id, [['asks', 'played']]);
  agent.nodes.push(node('bridge', 'mcp', { boundServer: 'bridge', enabledTools: ['fleet_ask'] }) as never);
  agent.edges.push({ id: 'bridge-asks', source: 'bridge', target: 'asks', data: { edgeType: 'mcp' } } as never);
  return agent;
};
const setupOf = (id: string): ChatSetup => ({ answerer: { kind: 'agent', id, name: id }, apps: [], level: 'never' });

beforeAll(async () => {
  server = await RealChatServer.start();
  server.ai.thinks = true;
  const { mutateLinks } = server.part<typeof import('@/backend/services/fleet/linkStore')>('backend/services/fleet/linkStore');
  await mutateLinks(() => ({
    links: [{ machineId: BOX, card: { machineId: BOX, publicKey: 'key', name: 'Box', addresses: [] }, pairedAt: new Date().toISOString(), scopesGranted: ['models'], scopesHeld: ['models'] } as never],
    result: undefined,
  }));
  const { loadItem, saveItem } = server.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const models = await loadItem<object[]>('models' as StorageKey, []);
  await saveItem('models' as StorageKey, [...models, {
    id: 'there', name: 'flow-Agent', displayName: 'Agent · Box', provider: 'fleet', adapter: 'fleet', ApiKey: 'relay', baseUrl: 'http://127.0.0.1:1/v1',
    fleet: { machineId: BOX, offered: 'Agent', callAs: 'flow-Agent', kind: 'agent' },
  }]);
  const { flowService } = server.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  await flowService.saveFlow(agentOf('far', [['far', 'there']]));
  await flowService.saveFlow(agentOf('two', [['first', 'there'], ['second', 'played']]));
  await flowService.saveFlow(agentOf('late', [['first', 'played'], ['second', 'there']]));
  await flowService.saveFlow(askingAgent('asking'));
  expect(await server.withApps(apps => apps.updateServerConfig('bridge', {
    name: 'bridge', transport: 'stdio', command: process.execPath, args: [path.resolve('__tests__/mcp/fixtures/fleetAskServer.mjs')], rootPath: server.inDb(),
    env: { FLUJO_ADDRESS: server.address, MACHINE: BOX }, disabled: false,
  } as never, { add: true }))).toMatchObject({ name: 'bridge' });
});
beforeEach(() => {
  line.isOut = false;
  line.asked = [];
  line.stopped = [];
});
afterEach(async () => {
  line.isOut = false;
  server.ai.finishAll();
  await server.rest();
  server.ai.thinks = true;
});
afterAll(() => server.close());

const open = (chat: string) => server.api().openChat(chat, { limit: 1_000 });
const talk = async (chat: string) => (await open(chat)).messages.map(({ role, content, flujoNotice }) => flujoNotice ?? `${role}: ${String(content)}`);
const askedAbout = (chat: string) => server.ai.told.filter(told => told.includes(`about ${chat}`)).length;
const ask = async (chat: string, answerer = 'far') => {
  await server.api().sendMessage(chat, { clientId: chat, text: `about ${chat}`, when: 'after', setup: setupOf(answerer) });
  await waitUntil(() => server.ai.isThinkingAbout(`about ${chat}`), { waitingFor: 'the AI there to be asked' });
};
const saysItWaits = (chat: string) => waitUntil(async () => {
  const { run, row } = await open(chat);
  return run?.waitsFor === 'machine' && run.app === 'Box' && row.waitsForMachine === 'Box';
}, { waitingFor: 'the chat to say which machine is away' });
const ended = (chat: string, status = 'completed') => waitUntil(async () => {
  const { row } = await open(chat);
  return row.status === status && !row.run;
}, { waitingFor: `the chat to be ${status}` });

/** The chat here and the one there. */
const chatsAbout = async (chat: string) => {
  const { listConversationSummaries } = server.part<typeof import('@/backend/execution/flow/conversationIndex')>('backend/execution/flow/conversationIndex');
  const ids = (await listConversationSummaries()).map(({ id }) => id);
  const talks = await Promise.all(ids.map(async id => ({ id, text: (await talk(id)).join() })));
  return talks.flatMap(({ id, text }) => text.includes(`about ${chat}`) ? [id] : []);
};

it('says that the machine is away, and shows the whole answer once it is back', async () => {
  await ask('line');
  line.goOut();
  await saysItWaits('line');
  await server.ai.goOn('about line', 'The whole answer.');
  expect((await open('line')).row.status).toBe('running');
  line.isOut = false;
  await ended('line');
  expect(await talk('line')).toEqual(['user: about line', 'assistant: The whole answer.']);
  expect([askedAbout('line'), new Set(line.asked.map(({ id }) => id)).size]).toEqual([1, 1]);
});

it('goes on after a restart with the run it had begun there', async () => {
  await ask('restart');
  await server.restart();
  await server.ai.goOn('about restart', 'The whole answer.');
  await ended('restart');
  expect(await talk('restart')).toEqual(['user: about restart', 'restarted', 'assistant: The whole answer.']);
  expect(new Set(line.asked.map(({ id }) => id)).size).toBe(1);
  expect(await chatsAbout('restart')).toHaveLength(2);
});

it('begins the next step of an agent only with the whole answer of the first one', async () => {
  await ask('steps', 'two');
  line.goOut();
  await saysItWaits('steps');
  await server.ai.goOn('about steps', [{ name: 'app_handoff_to_second', args: {} }]);
  expect(askedAbout('steps')).toBe(1);
  line.isOut = false;
  await server.ai.goOn('Handing off.', 'First step done.');
  await waitUntil(() => server.ai.isThinkingAbout('First step done.'), { waitingFor: 'the second step' });
  await server.ai.goOn('First step done.', 'Both steps done.');
  await ended('steps');
  expect((await talk('steps')).at(-1)).toBe('assistant: Both steps done.');
});

it('keeps a message of the person for after the answer, and gives it to nobody twice', async () => {
  await ask('later');
  line.goOut();
  await saysItWaits('later');
  await server.api().sendMessage('later', { clientId: 'next', text: 'and then?', when: 'now' });
  await server.ai.goOn('about later', 'The whole answer.');
  line.isOut = false;
  await waitUntil(() => server.ai.isThinkingAbout('and then?'), { waitingFor: 'the next question' });
  await server.ai.goOn('and then?', 'Nothing more.');
  await ended('later');
  expect(await talk('later')).toEqual(['user: about later', 'assistant: The whole answer.', 'user: and then?', 'assistant: Nothing more.']);
});

it('stops the run there when the person stops while the machine is away', async () => {
  await ask('stop');
  line.goOut();
  await saysItWaits('stop');
  await server.api().stopChat('stop', { run: (await open('stop')).run!.id, messages: [] });
  await waitUntil(async () => (await open('stop')).run === undefined, { waitingFor: 'the end here' });
  expect(line.stopped).toEqual([]);
  line.isOut = false;
  await waitUntil(() => line.stopped.length > 0, { waitingFor: 'the machine to hear of it' });
  expect(line.stopped).toEqual([line.asked[0].id]);
});

it('stops the run there also when FLUJO is closed before the machine is back', async () => {
  await ask('evening');
  line.goOut();
  await saysItWaits('evening');
  await server.api().stopChat('evening', { run: (await open('evening')).run!.id, messages: [] });
  await waitUntil(async () => (await open('evening')).run === undefined, { waitingFor: 'the end here' });
  await server.restart();
  expect(line.stopped).toEqual([]);
  line.isOut = false;
  await waitUntil(() => line.stopped.length > 0, { waitingFor: 'the machine to hear of it' });
  expect(line.stopped).toEqual([line.asked[0].id]);
});

it('goes on with another AI at once when the person chooses one meanwhile', async () => {
  await ask('other');
  line.goOut();
  await saysItWaits('other');
  await server.api().changeSetup('other', setupOf('agent'));
  await waitUntil(() => askedAbout('other') === 2, { waitingFor: 'the other AI' });
  line.isOut = false;
  await waitUntil(() => line.stopped.length > 0, { waitingFor: 'the machine to hear that nobody waits' });
  await waitUntil(() => server.ai.thinkersAbout('about other') === 1, { waitingFor: 'the AI there to be stopped' });
  await server.ai.goOn('about other', 'From here.');
  await ended('other');
  expect(await talk('other')).toEqual(['user: about other', 'assistant: From here.']);
});

it('says so when the machine no longer knows the run, and goes on when the person wants that', async () => {
  await ask('gone');
  line.goOut();
  await saysItWaits('gone');
  await server.api().deleteChats((await chatsAbout('gone')).filter(id => id !== 'gone'));
  line.isOut = false;
  await ended('gone', 'error');
  expect((await open('gone')).matters).toEqual([expect.objectContaining({ options: expect.objectContaining({ error: expect.objectContaining({ fleet: { code: 'run-gone', machineId: BOX, machineName: 'Box' } }) }) })]);
  const asked = askedAbout('gone');

  expect(server.ai.isThinkingAbout('about gone')).toBe(false);
  await server.api().answerMatter(matterOfEnd('gone'), { action: 'retry' });
  await server.ai.goOn('about gone', 'Done after all.');
  await ended('gone');
  expect(askedAbout('gone')).toBe(asked + 1);
  expect((await talk('gone')).at(-1)).toBe('assistant: Done after all.');
});

describe('fleet_ask', () => {
  /** The AI of the chat asks the machine with a tool. */
  async function askWithTheTool(chat: string): Promise<void> {
    const { encodeToolName } = server.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
    await server.api().sendMessage(chat, { clientId: chat, text: `begin ${chat}`, when: 'after', setup: setupOf('asking') });
    await server.ai.goOn(`begin ${chat}`, [{ name: encodeToolName('bridge', 'fleet_ask'), args: { message: `about ${chat}` } }]);
    await waitUntil(() => server.ai.isThinkingAbout(`about ${chat}`), { waitingFor: 'the AI there to be asked' });
  }
  async function getsTheAnswer(chat: string): Promise<void> {
    await server.ai.goOn(`Answer about ${chat}`, 'Passed on.');
    await ended(chat);
    expect((await talk(chat)).at(-1)).toBe('assistant: Passed on.');
    expect(new Set(line.asked.map(({ id }) => id)).size).toBe(1);
    expect(line.asked.filter(({ input }) => input)).toHaveLength(1);
  }

  it('waits while the machine is away, and gives the whole answer to the AI that asked', async () => {
    await askWithTheTool('tool');
    line.goOut();
    await saysItWaits('tool');
    await server.ai.goOn('about tool', 'Answer about tool');
    line.isOut = false;
    await getsTheAnswer('tool');
    expect(server.ai.told.filter(told => told.includes('about tool') && !told.includes('begin tool'))).toHaveLength(1);
  });

  it('goes on after a restart with the question it had asked, and asks the person nothing', async () => {
    await askWithTheTool('closed');
    await server.restart();
    await server.ai.goOn('about closed', 'Answer about closed');
    await getsTheAnswer('closed');
  });

  it('goes on after a restart also when the AI was told before that it still runs', async () => {
    const { _setHandBackAfterForTests } = server.part<typeof import('@/backend/execution/flow/handlers/handedBackToolCalls')>('backend/execution/flow/handlers/handedBackToolCalls');
    _setHandBackAfterForTests(() => waitUntil(() => server.ai.isThinkingAbout('about long')));
    await askWithTheTool('long');
    const isToldThatItRuns = () => waitUntil(() => server.ai.isThinkingAbout('This tool is still running'), { waitingFor: 'the AI to hear that the tool still runs' });
    await isToldThatItRuns();
    await server.restart();
    await isToldThatItRuns();
    expect((await server.api().needsYou()).matters).toEqual([]);
    const [, toolCallId] = /toolCallId\W+([\w-]+)/.exec(server.ai.told.findLast(told => told.includes('This tool is still running'))!)!;
    const isAskedAgain = (asked = line.asked.length) => waitUntil(() => line.asked.length > asked, { waitingFor: 'the machine to be asked again' });
    const waits = isAskedAgain();
    await server.ai.goOn('This tool is still running', [{ name: 'wait_tool_call', args: { toolCallId } }]);
    await waits;
    const goesOnWaiting = isAskedAgain();
    await server.restart();
    await goesOnWaiting;
    await server.ai.goOn('about long', 'Answer about long');
    await getsTheAnswer('long');
  });
});

describe.each([
  ['a machine as a seat', 'seat', { fleet: { machineId: BOX, target: 'flow-Agent', targetKind: 'agent' as const } }],
  ['an agent here whose second step runs there', 'agent', { flowId: 'late' }],
])('a meeting with %s', (_who, kind, who) => {
  const askedHere = () => server.ai.told.filter(told => told.includes('You are first.')).length;
  const said = async (chat: string) => (await open(chat)).messages
    .flatMap(({ agentMessage, content }) => agentMessage ? [`${agentMessage.senderName}: ${String(content)}`] : []);
  const begin = async (chat: string) => {
    const meeting = { participants: [{ id: 'fara', name: 'Fara', ...who }, { id: 'ben', name: 'Ben', flowId: 'agent' }], policy: { maxRounds: 1 } };
    await server.api().sendMessage(chat, { clientId: chat, text: `about ${chat}`, when: 'now', setup: { answerer: { kind: 'meeting', id: 'meeting', name: '' }, apps: [], level: 'never', meeting } });
    await server.ai.goOn('You are Ben', 'Short.');
    await waitUntil(async () => (await said(chat)).includes('Ben: Short.'), { waitingFor: 'the answer of Ben' });
    if (kind === 'agent') await server.ai.goOn('You are Fara', [{ name: 'handoff_to_second', args: {} }]);
    await waitUntil(() => line.asked.length === 1 && server.ai.isThinkingAbout('You are Fara'), { waitingFor: 'the AI there to be asked' });
  };
  /** The hold of the FLUJO that was closed on its meeting runs out. */
  const aWhilePasses = async (chat: string) => {
    const file = server.inDb('meetings', `${chat}.json`);
    const meeting = JSON.parse(await fs.readFile(file, 'utf8'));
    Object.assign(meeting.personaReservationIntent, { createdAt: 1, updatedAt: 1, expiresAt: 2 });
    await fs.writeFile(file, JSON.stringify(meeting));
  };
  const getsTheAnswer = async (chat: string) => {
    await waitUntil(async () => (await open(chat)).run === undefined, { waitingFor: 'the end of the meeting' });
    expect((await said(chat)).sort()).toEqual(['Ben: Short.', 'Fara: The whole answer.']);
    expect(new Set(line.asked.map(({ id }) => id)).size).toBe(1);
    expect(line.asked.filter(({ input }) => input)).toHaveLength(1);
  };

  it('waits while the machine is away', async () => {
    const chat = `${kind}-away`;
    await begin(chat);
    line.goOut();
    await server.ai.goOn('You are Fara', 'The whole answer.');
    line.isOut = false;
    await getsTheAnswer(chat);
  });

  it('goes on after a restart with the question it had asked', async () => {
    const chat = `${kind}-closed`;
    await begin(chat);
    const before = askedHere();
    await server.restart(() => aWhilePasses(chat));
    await server.ai.goOn('You are Fara', 'The whole answer.');
    await getsTheAnswer(chat);
    expect(askedHere()).toBe(before);
  });
});
