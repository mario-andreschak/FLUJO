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
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import type { SharedState } from '@/backend/execution/flow/types';
import { watchMachineMatters } from '@/backend/services/fleet/askForMatters';
import { FleetError } from '@/backend/services/fleet/errors';
import { recordFleetEvent } from '@/backend/services/fleet/events';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { mutateLinks } from '@/backend/services/fleet/linkStore';
import { updateFleetState } from '@/backend/services/fleet/stateFile';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { followMatters } from '@/backend/services/pendingInputs/matterNews';
import type { Matter, MattersAnswer } from '@/shared/types/chatPage';
import type { FleetLinkRecord } from '@/shared/types/fleet';
import type { StorageKey } from '@/shared/types/storage';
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
const listsAreSaved = () => updateFleetState('needs-you', {}, (state) => ({ state, result: undefined }));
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
  expect(matters[1]).toMatchObject({ source: 'machine', machine: { id: matters[1].id.split('~')[0], name: expect.stringMatching(/^Machine \d+$/) }, title: 'Plan launch' });
  expect(matters[1].id).toBe(`${matters[1].machine!.id}~chat-9~q`);
  expect(matters[1].chat).toBe(`${matters[1].machine!.id}~chat-9`);
  expect(matters[1].machine).not.toHaveProperty('knownAt');
  expect(mockFleetJson).toHaveBeenCalledTimes(40);
  expect(mockFleetJson).toHaveBeenCalledWith(machineId(0), '/api/needs-you?machines=none', { background: true });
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

  it('asks every half minute, one that is silent less and less often, and nobody when the last window closes', async () => {
    await setLinks([link(1), link(2)]);
    mockFleetJson.mockImplementation(async (id: string) => {
      if (id === machineId(2)) throw away();
      return says();
    });
    open();
    open();
    await untilAsked(2);
    for (let step = 0; step < 20; step += 1) await passTime(30_000, 2);
    const asked = (index: number) => mockFleetJson.mock.calls.filter(([id]) => id === machineId(index)).length;
    expect(asked(1)).toBeGreaterThanOrEqual(19);
    expect(asked(2)).toBeLessThanOrEqual(5);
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

  it('waits in the list while the machine is away', async () => {
    mockFleetFetch.mockRejectedValue(away());
    expect((await answer(id)).status).toBe(502);
    expect(await ids()).toContain(id);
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
