/** The one list of open matters also has what waits on the linked machines (#1914). Nothing ever waits for a machine. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
const mockFleetJson = jest.fn();
const mockFleetFetch = jest.fn();
jest.mock('@/backend/services/fleet/client', () => ({
  ...jest.requireActual('@/backend/services/fleet/client'),
  fleetJson: (...args: unknown[]) => mockFleetJson(...args),
  fleetFetch: (...args: unknown[]) => mockFleetFetch(...args),
}));
const mockProvider = jest.fn();
jest.mock('@/backend/services/fleet/machines', () => ({
  ...jest.requireActual('@/backend/services/fleet/machines'),
  describeManaged: (link: unknown) => mockProvider(link),
}));

import { GET } from '@/app/api/needs-you/route';
import { POST } from '@/app/api/needs-you/[id]/route';
import { PATCH } from '@/app/v1/chat/conversations/marks/route';
import { loadConversationMarks } from '@/backend/execution/flow/conversationMarks';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import type { SharedState } from '@/backend/execution/flow/types';
import { askForMatters, sendAnswersLeft, watchMachineMatters } from '@/backend/services/fleet/askForMatters';
import { FleetError } from '@/backend/services/fleet/errors';
import { recordFleetEvent, subscribeFleetEvents } from '@/backend/services/fleet/events';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { mutateLinks } from '@/backend/services/fleet/linkStore';
import { updateFleetState } from '@/backend/services/fleet/store';
import { fleetSavesSettled, installState } from '@/backend/services/fleet/store';
import { followMatters } from '@/backend/services/pendingInputs/matterNews';
import { PersonNews } from '@/backend/services/phones/personNews';
import type { Matter, MattersAnswer } from '@/shared/types/chatPage';
import type { FleetEvent, FleetLinkRecord } from '@/shared/types/fleet';
import { StorageKey } from '@/shared/types/storage';
import { saveItem } from '@/utils/storage/backend';
import { waitUntil } from '../helpers/waitFor';

let dataDir: string;
let previousDataDir: string | undefined;
const ends: Array<() => void> = [];

const machineId = (index: number) => `m_${'abcdefghijklmnopqrstuvwxyz234567'[index % 32]}${'ab'[Math.floor(index / 32)]}`.padEnd(28, 'z');
const link = (index: number): FleetLinkRecord => ({
  machineId: machineId(index),
  card: { protocol: 1, machineId: machineId(index), publicKey: 'k', name: `Machine ${index}`, kind: 'desktop', flujoVersion: '3.60.0', platform: 'linux', addresses: ['https://box.example.test'], issuedAt: 'x' },
  scopesGranted: [], scopesHeld: ['chat'], pairedAt: 'x',
} as FleetLinkRecord);
const setLinks = (links: FleetLinkRecord[]) => mutateLinks(() => ({ links, result: undefined }));

const matter = (id: string, askedAt = 5): Matter => ({
  id: `chat-9~${id}`, kind: 'question', source: 'chat', chat: 'chat-9', title: 'Plan launch', text: 'Which day?', actions: ['answer', 'decline'], askedAt,
});
const says = (...matters: Matter[]) => ({ version: 1, matters });
const away = () => FleetError.of('PEER_UNREACHABLE', 'It cannot be reached.');

const request = (url: string, init: RequestInit = {}) => new Request(`http://localhost${url}`, { ...init, headers: { host: 'localhost', ...init.headers } });
const list = async (search = '') => (await (await GET(request(`/api/needs-you${search}`) as never)).json() as MattersAnswer);
const ids = async (search = '') => (await list(search)).matters.map(({ id }) => id);
const answer = async (id: string, body: unknown = { action: 'decline' }) => {
  const response = await POST(request(`/api/needs-you/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) as never, { params: Promise.resolve({ id }) });
  return { status: response.status, body: await response.json() };
};
const forgetWhatIsInMemory = () => {
  Object.assign(globalThis, { __flujoFleetStore: undefined });
  globalThis.__flujoMatterNews?.clear();
};
/** Saves of one file run one after the other, so this one is the last. */
const listsAreSaved = () => updateFleetState('needs-you.json', {}, (value) => ({ value, result: undefined }));
const open = () => { ends.push(watchMachineMatters()); };

beforeEach(async () => {
  previousDataDir = process.env.FLUJO_DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-needs-you-machines-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  await fs.mkdir(path.join(dataDir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
  forgetWhatIsInMemory();
  for (const mock of [mockFleetJson, mockFleetFetch, mockProvider]) mock.mockReset();
  mockProvider.mockResolvedValue({});
  mockFleetJson.mockResolvedValue(says());
});

afterEach(async () => {
  for (const end of ends.splice(0)) end();
  jest.useRealTimers();
  await listsAreSaved();
  await fleetSavesSettled();
  if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = previousDataDir;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
});

it('opens at once with 40 linked machines of which half never answer, and has the others as they answer', async () => {
  await setLinks(Array.from({ length: 40 }, (_, index) => link(index)));
  await persistConversationState('conversations/chat-1' as StorageKey, {
    conversationId: 'chat-1', flowId: 'flow', title: 'Here', messages: [], status: 'awaiting_tool_approval', trackingInfo: { executionId: 'x', startTime: 0, nodeExecutionTracker: [] },
    pendingInputs: [{ askedBy: { kind: 'model' }, id: 'question-1', kind: 'question', toolCallId: 'c', askedAt: 1, text: 'Here?', questions: [] }],
  } as unknown as SharedState);
  const answers: Array<(value: unknown) => void> = [];
  mockFleetJson.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));

  expect(await ids()).toEqual(['chat-1~question-1']);
  await waitUntil(() => answers.length === 40, { waitingFor: 'all machines to be asked' });
  expect(await ids()).toEqual(['chat-1~question-1']);
  for (const give of answers.slice(0, 20)) give(says(matter('q')));
  await waitUntil(async () => (await ids()).length === 21, { waitingFor: 'the machines that answer' });
  const { matters } = await list();
  expect(matters[1]).toMatchObject({ source: 'chat', machine: { id: matters[1].id.split('~')[0], name: expect.stringMatching(/^Machine \d+$/) }, title: 'Plan launch' });
  expect(matters[1].id).toBe(`${matters[1].machine!.id}~chat-9~q`);
  expect(matters[1].chat).toBe(`${matters[1].machine!.id}~chat-9`);
  expect(matters[1].machine).not.toHaveProperty('knownAt');
  expect(mockFleetJson).toHaveBeenCalledTimes(40);
  expect(mockFleetJson).toHaveBeenCalledWith(machineId(0), '/api/needs-you?machines=none&workspaces=all', { background: true });
});

it('says nothing to a phone about a question in a try of an agent on another machine', async () => {
  await setLinks([link(1)]);
  mockFleetJson.mockResolvedValue(says({ ...matter('tried'), chat: 'try', isTry: true }, matter('q')));
  await list();
  await waitUntil(async () => (await ids()).length === 2, { waitingFor: 'the first answer' });
  const { news, waiting } = await new PersonNews().look({ personas: true, machines: true, workspaces: [{ name: 'default-workspace', onlyOwn: false }] });
  expect(news.map(({ chat }) => chat)).toEqual([`${machineId(1)}~chat-9`]);
  expect(waiting).toBe(1);
});

it('keeps what a machine said last, with the time, when it goes away and after a restart, until it answers again', async () => {
  await setLinks([link(1)]);
  mockFleetJson.mockResolvedValue(says(matter('q')));
  const before = Date.now();
  await list();
  await waitUntil(async () => (await ids()).length === 1, { waitingFor: 'the first answer' });
  await listsAreSaved();

  forgetWhatIsInMemory();
  mockFleetJson.mockRejectedValue(away());
  const [known] = (await list()).matters;
  expect(known.text).toBe('Which day?');
  expect(known.machine!.knownAt).toBeGreaterThanOrEqual(before);
  await waitUntil(() => mockFleetJson.mock.calls.length === 2, { waitingFor: 'the machine to be asked' });
  expect((await list()).matters).toEqual([known]);

  forgetWhatIsInMemory();
  mockFleetJson.mockResolvedValue(says(matter('q')));
  await list();
  await waitUntil(async () => !('knownAt' in (await list()).matters[0].machine!), { waitingFor: 'the machine to answer again' });
});

it('says from when a list is that was read before the last window closed', async () => {
  await setLinks([link(1)]);
  mockFleetJson.mockResolvedValue(says(matter('q')));
  await list();
  await waitUntil(async () => (await ids()).length === 1, { waitingFor: 'the first answer' });
  const [{ machine: { knownAt } }] = (await list()).matters as Array<{ machine: { knownAt?: number } }>;
  expect(knownAt).toBeUndefined();
  mockFleetJson.mockImplementation(() => new Promise(() => undefined));
  const later = Date.now() + 8 * 60 * 60_000;
  jest.spyOn(Date, 'now').mockImplementation(() => later);
  const [known] = (await list()).matters;
  jest.restoreAllMocks();
  expect(known.machine!.knownAt).toBeLessThan(later - 7 * 60 * 60_000);
});

it('knows from when a list is, also when the machine is said to be back while it is asked', async () => {
  await setLinks([link(1)]);
  mockFleetJson.mockImplementation(() => new Promise(() => undefined)).mockImplementationOnce(async () => {
    const isHeard = new Promise<void>((resolve) => { ends.push(subscribeFleetEvents(() => resolve())); });
    recordFleetEvent({ kind: 'machine.reachable', machineId: machineId(1), text: 'back' });
    await isHeard;
    return says(matter('q'));
  });
  ends.push(watchMachineMatters());
  await waitUntil(async () => (await ids()).length === 1, { waitingFor: 'the list of the machine' });
  expect((await list()).matters[0].machine).not.toHaveProperty('knownAt');
});

it('does not list a second time what a chat here asks for an agent of that machine', async () => {
  await setLinks([link(1)]);
  const approval = (id: string): Matter => ({ ...matter(id), kind: 'approval', actions: ['approve', 'reject'] });
  const own = (pendingInputs: unknown[]) => persistConversationState('conversations/chat-1' as StorageKey, {
    conversationId: 'chat-1', flowId: 'flow', title: 'Here', messages: [], status: 'running', trackingInfo: { executionId: 'x', startTime: 0, nodeExecutionTracker: [] }, pendingInputs,
  } as unknown as SharedState);
  await own([{
    askedBy: { kind: 'model' }, id: 'step-1', kind: 'approval', toolCallId: 'step-1', askedAt: 1, text: 'write', toolCall: { id: 'step-1', type: 'function', function: { name: 'write', arguments: '{}' } },
    standsFor: { machineId: machineId(1), toolCallId: 'call-1' },
  }]);
  mockFleetJson.mockResolvedValue(says(approval('call-1'), approval('call-2')));
  await list();
  await waitUntil(async () => (await ids()).length === 2, { waitingFor: 'what the machine asks besides' });
  expect(await ids()).toEqual(['chat-1~step-1', `${machineId(1)}~chat-9~call-2`]);

  await own([]);
  expect(await ids()).toEqual([`${machineId(1)}~chat-9~call-2`]);
  const later = Date.now() + 60_000;
  jest.spyOn(Date, 'now').mockImplementation(() => later);
  await list();
  await waitUntil(async () => (await ids()).length === 2, { waitingFor: 'the machine, which still asks' });
  jest.restoreAllMocks();
});

it('sends a machine that sleeps nothing', async () => {
  await setLinks([link(1)]);
  mockProvider.mockResolvedValue({ state: 'sleeping' });
  open();
  await waitUntil(() => mockProvider.mock.calls.length === 1, { waitingFor: 'the look at its provider' });
  expect(await ids()).toEqual([]);
  expect(mockFleetJson).not.toHaveBeenCalled();
});

it('forgets a machine that is no longer linked', async () => {
  await setLinks([link(1)]);
  mockFleetJson.mockResolvedValue(says(matter('q')));
  await list();
  await waitUntil(async () => (await ids()).length === 1, { waitingFor: 'the first answer' });
  await setLinks([]);
  expect(await ids()).toEqual([]);
});

describe('while a window shows the list', () => {
  beforeEach(() => { jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] }); });
  /** A machine that was asked has a timer for the next time. */
  const untilAsked = async (machines: number) => {
    while (jest.getTimerCount() < machines) await new Promise((resolve) => setImmediate(resolve));
  };
  const passTime = async (ms: number, machines: number) => {
    await jest.advanceTimersByTimeAsync(ms);
    await untilAsked(machines);
  };

  /** No question is on its way to a machine any more. */
  const isQuiet = async () => {
    await askForMatters();
    const { machines } = installState('askForMatters', () => ({ machines: new Map<string, { asking?: Promise<void> }>() }));
    await waitUntil(() => [...machines.values()].every(({ asking }) => !asking), { waitingFor: 'the last question to a machine' });
  };

  it('asks every half minute, one that is silent less and less often, and nobody when the last window closes', async () => {
    await setLinks([link(1), link(2)]);
    mockFleetJson.mockImplementation(async (id: string) => {
      if (id === machineId(2)) throw away();
      return says();
    });
    open();
    open();
    await untilAsked(2);
    for (let step = 0; step < 20; step += 1) {
      await list();
      await passTime(30_000, 2);
    }
    const asked = (index: number) => mockFleetJson.mock.calls.filter(([id]) => id === machineId(index)).length;
    expect(asked(1)).toBeGreaterThanOrEqual(19);
    expect(asked(2)).toBeLessThanOrEqual(5);
    await isQuiet();
    ends.pop()!();
    ends.pop()!();
    mockFleetJson.mockClear();
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    expect(mockFleetJson).not.toHaveBeenCalled();
  });

  it('asks a machine that cannot tell only once, and again when it may', async () => {
    await setLinks([link(1)]);
    mockFleetJson.mockRejectedValue(FleetError.of('PEER_REFUSED', 'No.', { detail: '404: Not found' }));
    open();
    await untilAsked(1);
    for (let step = 0; step < 10; step += 1) await passTime(5 * 60_000, 1);
    expect(mockFleetJson).toHaveBeenCalledTimes(1);
    await setLinks([{ ...link(1), scopesHeld: ['chat', 'impersonate'] }]);
    mockFleetJson.mockResolvedValue(says(matter('q')));
    recordFleetEvent({ kind: 'machine.reachable', machineId: machineId(1), text: 'back' });
    while ((await ids()).length === 0) await new Promise((resolve) => setImmediate(resolve));
    expect(mockFleetJson).toHaveBeenCalledTimes(2);
  });
});

it('tells an open window what came and what went', async () => {
  await setLinks([link(1)]);
  const words: Array<{ opened: Matter[]; closed: string[] }> = [];
  const view = await followMatters({ personas: true, machines: true });
  ends.push(view.watch((word) => words.push(word)));
  const phone = await followMatters({ personas: false, machines: false });
  const onPhone: unknown[] = [];
  ends.push(phone.watch((word) => onPhone.push(...word.opened, ...word.closed)));
  mockFleetJson.mockResolvedValue(says(matter('q')));
  open();
  await waitUntil(() => words.length === 1, { waitingFor: 'the matter', timeoutMs: 5_000 });
  expect(words[0].opened.map(({ id }) => id)).toEqual([`${machineId(1)}~chat-9~q`]);
  mockFleetJson.mockResolvedValue(says());
  await setLinks([]);
  recordFleetEvent({ kind: 'machine.unlinked', machineId: machineId(1), text: 'gone' });
  await waitUntil(() => words.length === 2, { waitingFor: 'its end', timeoutMs: 5_000 });
  expect(words[1].closed).toEqual([`${machineId(1)}~chat-9~q`]);
  expect(onPhone).toEqual([]);
});

describe('an answer', () => {
  const id = `${machineId(1)}~chat-9~q`;
  beforeEach(async () => {
    await setLinks([link(1), link(2)]);
    mockFleetJson.mockImplementation(async (machine: string) => says(...(machine === machineId(1) ? [matter('q'), matter('r', 6)] : [])));
    await list();
    await waitUntil(async () => (await ids()).length === 2, { waitingFor: 'the matters' });
  });

  it('goes to the machine that asked, is out of the list from the version it says, and names who was first', async () => {
    const lists: Array<(value: unknown) => void> = [];
    const now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now + 60_000);
    mockFleetJson.mockImplementation((machine: string) => machine === machineId(1) ? new Promise((resolve) => { lists.push(resolve); }) : Promise.resolve(says()));
    open();
    await waitUntil(async () => { await list(); return lists.length === 1; }, { waitingFor: 'the next question' });
    mockFleetFetch.mockResolvedValue(Response.json({ at: { matters: 7 }, answer: { action: 'answer', answers: [['Monday']] }, by: 'Studio' }));

    const given = { action: 'answer', answers: [['Tuesday']] };
    const { status, body } = await answer(id, given);
    expect({ status, body }).toEqual({ status: 200, body: { at: { list: expect.any(Number), matters: expect.any(Number) }, answer: { action: 'answer', answers: [['Monday']] }, by: 'Studio' } });
    expect(mockFleetFetch).toHaveBeenCalledTimes(1);
    const [machine, address, init] = mockFleetFetch.mock.calls[0];
    expect([machine, address, init.method, JSON.parse(init.body), init.background]).toEqual([machineId(1), '/api/needs-you/chat-9~q', 'POST', given, undefined]);

    lists[0](says(matter('q'), matter('r', 6)));
    await waitUntil(() => lists.length === 2, { waitingFor: 'the question after the answer' });
    const after = await list();
    expect(after.matters.map((left) => left.id)).toEqual([`${machineId(1)}~chat-9~r`]);
    expect(after.version).toBeGreaterThanOrEqual(body.at.matters);
    jest.restoreAllMocks();
  });

  describe('for a machine that is away', () => {
    const answeredAt = async () => (await list()).matters.find((open) => open.id === id)?.answeredAt;
    const isBack = () => recordFleetEvent({ kind: 'machine.reachable', machineId: machineId(1), text: 'back' });
    const sent = () => mockFleetFetch.mock.calls.map(([, , init]) => JSON.parse(init.body));
    const taken = (by?: string) => async () => Response.json({ at: {}, answer: { action: 'decline' }, ...(by ? { by } : {}) });
    beforeEach(async () => {
      mockFleetFetch.mockRejectedValue(away());
      mockFleetJson.mockRejectedValue(away());
      expect(await answer(id)).toMatchObject({ status: 202, body: { answer: { action: 'decline' } } });
    });

    it('is taken at once, stands in the list as answered, and goes there when the machine is back, also when nobody looks', async () => {
      expect(await answeredAt()).toEqual(expect.any(Number));
      expect(await answer(id, { action: 'answer', answers: [['Monday']] })).toMatchObject({ status: 202, body: { answer: { action: 'decline' } } });
      await waitUntil(() => mockFleetFetch.mock.calls.length === 2, { waitingFor: 'the second try' });
      mockFleetFetch.mockImplementation(taken());
      mockFleetJson.mockResolvedValue(says(matter('r', 6)));
      isBack();
      await waitUntil(async () => !(await ids()).includes(id), { waitingFor: 'the machine to take it' });
      expect(sent()).toEqual(Array(sent().length).fill({ action: 'decline' }));
    });

    it('is still there after a restart, which sends it', async () => {
      await listsAreSaved();
      forgetWhatIsInMemory();
      expect(await answeredAt()).toEqual(expect.any(Number));
      forgetWhatIsInMemory();
      mockFleetFetch.mockClear().mockImplementation(taken());
      await sendAnswersLeft();
      await waitUntil(() => mockFleetFetch.mock.calls.length === 1, { waitingFor: 'the answer to be sent' });
      expect(sent()).toEqual([{ action: 'decline' }]);
    });

    it.each([
      ['on another machine', taken('Laptop'), { chat: 'Plan launch', by: 'Laptop' }],
      ['by nobody any more', async () => Response.json({ error: 'gone' }, { status: 404 }), { chat: 'Plan launch' }],
    ])('says with what happened when it came too late: it was awaited %s', async (_how, reply, late) => {
      const events: FleetEvent[] = [];
      ends.push(subscribeFleetEvents((event) => { events.push(event); }));
      mockFleetFetch.mockImplementation(reply);
      isBack();
      await waitUntil(() => events.some(({ kind }) => kind === 'answer'), { waitingFor: 'the word about it' });
      expect(events.find(({ kind }) => kind === 'answer')).toMatchObject({ machineId: machineId(1), answer: late });
    });

    it('is kept while that FLUJO is locked, and asks again when it does not fit', async () => {
      mockFleetJson.mockResolvedValue(says(matter('q'), matter('r', 6)));
      mockFleetFetch.mockClear().mockImplementation(async () => Response.json({ error: 'locked' }, { status: 423 }));
      isBack();
      await waitUntil(() => mockFleetFetch.mock.calls.length > 0, { waitingFor: 'the next try' });
      await waitUntil(async () => (await list()).matters.every(({ machine }) => machine!.knownAt === undefined), { waitingFor: 'its list' });
      expect(await answeredAt()).toEqual(expect.any(Number));
      mockFleetFetch.mockImplementation(async () => Response.json({ error: 'It changed.' }, { status: 409 }));
      isBack();
      await waitUntil(async () => await answeredAt() === undefined, { waitingFor: 'the question to be open again' });
      expect(await ids()).toContain(id);
    });
  });

  it('reaches a matter in another workspace of its machine', async () => {
    mockFleetJson.mockResolvedValue(says({ ...matter('q'), workspace: 'shop' }, { ...matter('evil'), workspace: '../x' } as Matter));
    recordFleetEvent({ kind: 'machine.state', machineId: machineId(1), text: 'news' });
    ends.push(watchMachineMatters());
    const there = `${machineId(1)}~@shop~chat-9~q`;
    await waitUntil(async () => (await ids()).includes(there), { waitingFor: 'the matter of the workspace' });
    const { matters } = await list();
    expect(matters.filter(({ machine }) => machine!.id === machineId(1)).map(({ chat }) => chat)).toEqual([`${machineId(1)}~@shop~chat-9`]);
    mockFleetFetch.mockImplementation(async () => Response.json({ at: {}, answer: { action: 'decline' } }));
    expect((await answer(there)).status).toBe(200);
    expect(mockFleetFetch.mock.calls[0][1]).toBe('/api/needs-you/chat-9~q?workspace=shop');
  });

  it('does not make this FLUJO ask without end when the machine knows no such list', async () => {
    mockFleetJson.mockClear().mockRejectedValue(FleetError.of('PEER_REFUSED', 'No.', { detail: '404: Not found' }));
    open();
    recordFleetEvent({ kind: 'machine.state', machineId: machineId(1), text: 'older' });
    await waitUntil(async () => !(await ids()).includes(id), { waitingFor: 'the look at the older FLUJO' });
    mockFleetFetch.mockImplementation(async () => Response.json({ error: 'Not found' }, { status: 404 }));
    const timers = jest.spyOn(globalThis, 'setTimeout');
    await answer(id);
    await waitUntil(() => timers.mock.calls.some(([, ms]) => ms === 30_000 || ms === 60_000), { waitingFor: 'a pause before it is asked again' });
    timers.mockRestore();
  });

  it('says what the machine says when it does not fit or nobody waits any more', async () => {
    mockFleetFetch.mockResolvedValue(Response.json({ error: 'This action does not fit what is asked.' }, { status: 400 }));
    expect(await answer(id)).toEqual({ status: 400, body: { error: 'This action does not fit what is asked.' } });
    expect(await ids()).toContain(id);
    mockFleetFetch.mockResolvedValue(Response.json({ error: 'Nothing waits for this answer any more.' }, { status: 404 }));
    mockFleetJson.mockResolvedValue(says(matter('r', 6)));
    expect((await answer(id)).status).toBe(404);
    expect(await ids()).not.toContain(id);
  });

  it('is refused for a linked machine, which does not see what waits on the others either', async () => {
    await runForLinkedMachine(machineId(2), async () => {
      expect(await ids()).toEqual([]);
      expect((await answer(id)).status).toBe(403);
    });
    expect(await ids('?machines=none')).toEqual([]);
    expect(mockFleetFetch).not.toHaveBeenCalled();
  });

  it('is refused for a request that does not come from this computer or its sign-in', async () => {
    const mode = process.env.FLUJO_EXPOSURE_MODE;
    process.env.FLUJO_EXPOSURE_MODE = 'network';
    const { matterViewer } = await import('@/app/api/needs-you/_viewer');
    try {
      expect(await matterViewer(request('/api/needs-you'))).toEqual({ personas: false, machines: false });
    } finally {
      if (mode === undefined) delete process.env.FLUJO_EXPOSURE_MODE;
      else process.env.FLUJO_EXPOSURE_MODE = mode;
    }
  });
});

it('knows what the person has seen of a chat that could not finish there, on this machine or on that one, and tells it', async () => {
  await setLinks([link(1)]);
  const chat = `${machineId(1)}~chat-9`;
  const ended = (seenAt: number): Matter => ({ ...matter('ended', 50), kind: 'decision', actions: ['retry', 'put-away'], seenAt });
  let seenThere = 7;
  mockFleetJson.mockImplementation(async () => says(matter('q'), ended(seenThere)));
  const seen = async () => (await list()).matters.map(({ id, seenAt }) => [id.split('~').at(-1), seenAt]);
  await list();
  await waitUntil(async () => (await ids()).length === 2, { waitingFor: 'the first answer' });
  const { since } = await loadConversationMarks();
  expect(await seen()).toEqual([['q', undefined], ['ended', since]]);

  const news = await followMatters({ personas: true, machines: true });
  const told: Matter[] = [];
  ends.push(news.watch(({ opened }) => { told.push(...opened); }));
  mockFleetFetch.mockImplementation(async (_machine, _address, { body }) => {
    seenThere = JSON.parse(body).updates[0].marks.seenAt ?? 0;
    return Response.json({ at: {} });
  });
  const mark = (seenAt: number | null) => PATCH(request('/v1/chat/conversations/marks', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ updates: [{ id: chat, marks: { seenAt } }] }),
  }) as never);
  const { at } = await (await mark(since + 50)).json();
  expect(at.matters).toBeLessThanOrEqual(news.version);
  expect(told.at(-1)).toMatchObject({ chat, seenAt: since + 50 });
  await mark(null);
  expect(await seen()).toEqual([['q', undefined], ['ended', 0]]);
});

it('tells a machine what was seen here of its chats, also when it was away and after a restart', async () => {
  await setLinks([link(1)]);
  const ended = (chat: string): Matter => ({ ...matter('ended', 50), id: `${chat}~ended`, chat, kind: 'decision', actions: ['retry', 'put-away'], seenAt: 7 });
  mockFleetJson.mockImplementation(async () => says(ended('chat-9'), { ...ended('chat-8'), workspace: 'shop' }));
  await list();
  await waitUntil(async () => (await ids()).length === 2, { waitingFor: 'the first answer' });
  const mark = (chat: string, seenAt: number) => PATCH(request('/v1/chat/conversations/marks', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ updates: [{ id: `${machineId(1)}~${chat}`, marks: { seenAt } }] }),
  }) as never);
  mockFleetFetch.mockRejectedValue(away());
  await mark('chat-9', 50);
  await waitUntil(() => mockFleetFetch.mock.calls.length > 0, { waitingFor: 'the machine to be told' });
  await mark('@shop~chat-8', 51);
  await listsAreSaved();

  forgetWhatIsInMemory();
  mockFleetFetch.mockReset().mockImplementation(async () => Response.json({ at: {} }));
  const before = mockFleetJson.mock.calls.length;
  await list();
  // It is asked for its list only once it knows all of them.
  await waitUntil(() => mockFleetJson.mock.calls.length > before, { waitingFor: 'the machine to be told again' });
  expect(mockFleetFetch.mock.calls.map(([machine, address, { method, body, background }]) => [machine, address, method, JSON.parse(body), background]).toSorted()).toEqual([
    [machineId(1), '/v1/chat/conversations/marks', 'PATCH', { updates: [{ id: 'chat-9', marks: { seenAt: 50 } }], olderFailures: true }, true],
    [machineId(1), '/v1/chat/conversations/marks?workspace=shop', 'PATCH', { updates: [{ id: 'chat-8', marks: { seenAt: 51 } }], olderFailures: true }, true],
  ].toSorted());
  await listsAreSaved();
  const asked = mockFleetJson.mock.calls.length;
  forgetWhatIsInMemory();
  await list();
  await waitUntil(() => mockFleetJson.mock.calls.length > asked, { waitingFor: 'the next question' });
  expect(mockFleetFetch).toHaveBeenCalledTimes(2);
});

it('says to a linked machine which automations could not finish, once for each, until they run again', async () => {
  const run = (id: string, plannedExecutionId: string, updatedAt: number, more: Partial<SharedState> = {}) => persistConversationState(`conversations/${id}` as StorageKey, {
    conversationId: id, flowId: 'flow', title: plannedExecutionId, messages: [], source: 'schedule', unattended: true, plannedExecutionId, createdAt: updatedAt, updatedAt,
    status: 'error', lastError: { message: `No answer in ${id}`, occurredAt: updatedAt }, trackingInfo: { executionId: id, startTime: 0, nodeExecutionTracker: [] }, ...more,
  } as unknown as SharedState);
  await saveItem(StorageKey.PLANNED_EXECUTIONS, { version: 1, paused: false, executions: [{ id: 'News' }, { id: 'Shop' }, { id: 'Quiet', tell: 'never' }].map(one => ({ tell: 'always', ...one, trigger: { type: 'schedule', cron: '0 9 * * 1' } })) });
  await loadConversationMarks();
  const at = Date.now() + 1_000;
  await run('news-1', 'News', at);
  await run('news-2', 'News', at + 1);
  await run('shop-1', 'Shop', at);
  await run('quiet-1', 'Quiet', at);
  await run('shop-2', 'Shop', at + 1, { status: 'completed', lastError: undefined });
  const failed = async () => (await list('?machines=none&workspaces=all')).matters.map(({ id }) => id).toSorted();
  expect(await failed()).toEqual(['news-2~ended', 'shop-1~ended']);
  expect(await ids()).toEqual([]);
  const { matters } = await list('?machines=none&workspaces=all');
  expect(matters.find(({ chat }) => chat === 'news-2')).toMatchObject({
    kind: 'decision', source: 'automation', title: 'News', text: 'No answer in news-2', actions: ['retry', 'put-away'], options: { error: { message: 'No answer in news-2' } },
  });

  const seen = async (id: string, seenAt: number | null = Date.now() + 60_000) => PATCH(request('/v1/chat/conversations/marks', {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ updates: [{ id, marks: { seenAt } }], olderFailures: true }),
  }) as never);
  await seen('news-2');
  await seen('shop-1');
  expect(Object.keys((await loadConversationMarks()).marks).toSorted()).toEqual(['news-1', 'news-2', 'shop-1']);
  expect(await failed()).toEqual(['news-2~ended']);
  await seen('news-2', null);
  const { marks } = await loadConversationMarks();
  expect([marks['news-1']?.seenAt, marks['news-2']?.seenAt]).toEqual([0, 0]);
  await seen('news-2');
  await run('news-3', 'News', Date.now() + 120_000, { status: 'completed', lastError: undefined });
  expect(await failed()).toEqual([]);
});
