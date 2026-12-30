/** Phones hear what waits in the chats, sent to stand-ins for the servers of Google, Apple and Mozilla (#2170). */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newSenderKeys } from '@/backend/services/phones/seal';

const sent: Array<{ to: string; message: Record<string, any>; headers: Record<string, string> }> = [];
let mockText = '';
jest.mock('@/backend/services/phones/seal', () => {
  const seal = jest.requireActual('@/backend/services/phones/seal');
  return { ...seal, sealForReader: (text: string, ...rest: unknown[]) => { mockText = text; return seal.sealForReader(text, ...rest); } };
});

import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { changeConversationMarks, loadConversationMarks } from '@/backend/execution/flow/conversationMarks';
import type { SharedState } from '@/backend/execution/flow/types';
import { fleetSavesSettled, installState } from '@/backend/services/fleet/store';
import { forgetPhonesOf, noteUse, phonesView, registerPhone, removePhone, startPhones, tryPhone } from '@/backend/services/phones';
import { wordsFor } from '@/app/phone/wordsForPhones';
import { readPhones } from '@/backend/services/phones/phones';
import { nextFor } from '@/backend/services/phones/whatToTell';
import { EVERYBODY } from '@/backend/services/phones/whoHears';
import type { PhoneChoices } from '@/shared/types/phones';
import { flowService } from '@/backend/services/flow';
import { deleteFlowAndMoveUses } from '@/backend/services/flow/flowDeletion';
import { getSchedulerService } from '@/backend/services/scheduler';
import { deleteTrashItemForGood, listTrash } from '@/backend/services/trash';
import type { Flow } from '@/shared/types/flow';
import type { TriggerConfig } from '@/shared/types/plannedExecution';
import type { StorageKey } from '@/shared/types/storage';
import { createWorkspace, runWithWorkspace } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';

const GOOGLE = 'https://fcm.googleapis.com/fcm/send/one';
const APPLE = 'https://web.push.apple.com/two';
const usual: PhoneChoices = { language: 'en', sound: true, always: false, withoutName: false };
const open = { sees: { personas: true, machines: false } };
const keys = { p256dh: newSenderKeys().publicKey, auth: Buffer.alloc(16, 1).toString('base64url') };

let dataDir: string;
let answers: Array<() => Response>;
const realFetch = globalThis.fetch;
const taken = () => new Response(null, { status: 201 });
const noInternet = (): Response => { throw new TypeError('fetch failed'); };

const register = (endpoint = GOOGLE, choices: Partial<PhoneChoices> = {}) =>
  registerPhone({ address: { endpoint, keys }, name: 'Pixel', choices: { ...usual, ...choices } }, 'https://flujo.example', open);
const chat = (id: string, change: Partial<SharedState> = {}) => persistConversationState(`conversations/${id}` as StorageKey, {
  conversationId: id, flowId: 'flow', title: `Chat ${id}`, messages: [], status: 'completed', finishedAt: Date.now(), updatedAt: Date.now(), source: 'chat',
  trackingInfo: { executionId: 'x', startTime: 0, nodeExecutionTracker: [] }, ...change,
} as unknown as SharedState);
const asks = (id: string, askedAt = Date.now()) => chat(id, {
  status: 'awaiting_tool_approval',
  pendingInputs: [{ askedBy: { kind: 'model' }, id: `question-${id}`, kind: 'question', toolCallId: 'c', askedAt, text: 'A secret question?', questions: [] }],
} as unknown as Partial<SharedState>);
const seen = (id: string) => changeConversationMarks([{ id, marks: { seenAt: Date.now() + 1 } }]);
const until = (count: number) => waitUntil(() => sent.length >= count, { waitingFor: `${count} messages`, timeoutMs: 20_000 });
const sentTo = (to: string) => sent.filter((one) => one.to === to).map(({ message }) => message);
const texts = () => sent.map(({ message }) => message.notification ? `${message.notification.title}: ${message.notification.body}` : `close ${message.close}`);
/** As after a new start: nothing but the files is known. */
async function restart(): Promise<void> {
  const state = installState<{ stop?: () => void; next?: { timer: NodeJS.Timeout } }>('phones', () => ({}));
  clearTimeout(state.next?.timer);
  state.stop?.();
  await fleetSavesSettled();
  Object.assign(globalThis, { __flujoFleetStore: undefined });
}
/** What is in the chats already is old for a new phone, so the first look has to be over. */
const firstLook = () => waitUntil(async () => (await readPhones()).every(({ from }) => from !== undefined), { waitingFor: 'the first look' });

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-phones-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  await fs.mkdir(path.join(dataDir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
  Object.assign(globalThis, { __flujoFleetStore: undefined, __flujo_workspace_names: undefined });
  globalThis.__flujoMatterNews?.clear();
  await startPhones(wordsFor);
  sent.length = 0;
  answers = [];
  globalThis.fetch = (async (to: string, init: RequestInit) => {
    const answer = (answers.shift() ?? taken)();
    if (answer.ok) sent.push({ to: String(to), message: JSON.parse(mockText), headers: init.headers as Record<string, string> });
    return answer;
  }) as typeof fetch;
});

afterEach(async () => {
  await restart();
  globalThis.fetch = realFetch;
  delete process.env.FLUJO_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
});

it('tells about what is new with the name and the state only, and opens that chat', async () => {
  await chat('old');
  await register();
  await firstLook();
  expect(sent).toEqual([]);
  await asks('a');
  await until(1);
  const [{ to, message, headers }] = sent;
  expect(to).toBe(GOOGLE);
  expect(message).toEqual({
    web_push: 8030, waiting: 1,
    notification: {
      title: 'Chat a', body: 'Needs you', tag: 'default-workspace/a', silent: false, app_badge: '1',
      navigate: 'https://flujo.example/chat?workspace=default-workspace&conversation=a',
    },
  });
  expect(headers).toMatchObject({ Urgency: 'high', TTL: '604800', 'Content-Encoding': 'aes128gcm' });
  expect(headers.Topic).toMatch(/^[\w-]{32}$/);
  expect(headers.Topic).not.toContain('workspace');
}, 30_000);

it('tells once that something was deleted here that an automation needs, and takes it back when that is settled', async () => {
  const agent = (id: string, name: string) => flowService.saveFlow({ id, name, nodes: [], edges: [] } as unknown as Flow);
  const automation = (name: string, flowId: string) => getSchedulerService()
    .create({ name, prompt: 'Go', enabled: true, trigger: { type: 'webhook' } as TriggerConfig, flowId });
  await agent('old', 'Old agent');
  await agent('report', 'Report writer');
  await automation('Noon', 'old');
  const { execution } = await automation('Morning', 'report');
  await deleteFlowAndMoveUses('old', null, null);
  await register();
  await firstLook();
  expect(sent).toEqual([]);

  await deleteFlowAndMoveUses('report', null, null);
  await until(1);
  expect(sent[0].message).toMatchObject({
    waiting: 2,
    notification: { title: 'Report writer', body: 'Needs you', navigate: expect.stringContaining('conversation=missing%7Eagent%3Areport') },
  });
  for (const { id } of await listTrash({ kind: 'flow' })) await deleteTrashItemForGood(id);
  await restart();
  globalThis.__flujoMatterNews?.clear();
  await startPhones(wordsFor);
  await getSchedulerService().update(execution!.id, { enabled: false });
  await until(2);
  expect(texts()).toEqual(['Report writer: Needs you', expect.stringMatching(/^close .*missing~agent:report$/)]);
  expect(sent[1].message.waiting).toBe(1);
}, 60_000);

it('takes the message back when the answer was given elsewhere, but never from an iPhone', async () => {
  await register();
  await register(APPLE);
  await firstLook();
  await asks('a');
  await until(2);
  await chat('a', { status: 'running' });
  await until(3);
  expect(sent[2]).toMatchObject({ to: GOOGLE, message: { web_push: 8030, close: ['default-workspace/a'], waiting: 0 } });
  await asks('b');
  await until(5);
  expect(sentTo(APPLE).map(({ notification }) => notification?.title)).toEqual(['Chat a', 'Chat b']);
}, 30_000);

it('makes one message of several, in the language of the phone, and leaves the names out when asked to', async () => {
  await register(GOOGLE, { language: 'de', sound: false });
  await register(APPLE, { withoutName: true });
  await firstLook();
  await Promise.all([asks('a'), chat('b', { status: 'error', lastError: { message: 'x' } } as unknown as Partial<SharedState>), chat('c')]);
  await until(2);
  const [german] = sent.filter(({ to }) => to === GOOGLE);
  expect(german.message.notification).toMatchObject({ title: '3 Chats haben etwas Neues', tag: 'several', silent: true, navigate: 'https://flujo.example/chat' });
  expect(german.message.notification.body.split('\n').sort()).toEqual(['Chat a: Braucht dich', 'Chat b: Konnte nicht weitermachen', 'Chat c: Fertig']);
  expect(JSON.stringify(sent.find(({ to }) => to === APPLE)!.message)).not.toMatch(/Chat [abc]/);
  expect(JSON.stringify(sent)).not.toContain('secret question');
}, 30_000);

it('tells nothing about a chat somebody saw, and waits while somebody uses FLUJO', async () => {
  await register();
  await register(APPLE, { always: true });
  await firstLook();
  await chat('seen');
  await seen('seen');
  noteUse(EVERYBODY, 'window', { agoMs: 1_000, left: false });
  await asks('waits');
  await until(1);
  expect(sent.map(({ to }) => to)).toEqual([APPLE]);
  expect(texts()).toEqual(['Chat waits: Needs you']);
  noteUse(EVERYBODY, 'window', { agoMs: 60_000, left: true });
  await until(2);
  expect(sentTo(GOOGLE)).toHaveLength(1);
}, 30_000);

it('tells what came while the person used FLUJO and did not look at it, once they are gone', async () => {
  await register();
  await firstLook();
  noteUse(EVERYBODY, 'window', { agoMs: 0, left: false });
  await Promise.all([asks('elsewhere'), asks('looked')]);
  await seen('looked');
  noteUse(EVERYBODY, 'window', { agoMs: 0, left: true });
  await until(1);
  expect(texts()).toEqual(['Chat elsewhere: Needs you']);
}, 30_000);

it('takes nothing back from a phone that cleared its messages itself', async () => {
  const id = await register();
  await firstLook();
  await asks('a');
  await until(1);
  noteUse('somebody-else', 'window', { agoMs: 0, left: true, cleared: id });
  noteUse(EVERYBODY, 'window', { agoMs: 0, left: true, cleared: id });
  await waitUntil(async () => Object.keys((await readPhones())[0].shown).length === 0, { waitingFor: 'the phone to be clear' });
  await chat('a', { status: 'running' });
  await asks('b');
  await until(2);
  expect(sent[1].message).toMatchObject({ waiting: 1, notification: { title: 'Chat b' } });
  expect(sent[1].message).not.toHaveProperty('close');
}, 30_000);

describe('what a phone is told next', () => {
  const words = { state: { 'needs-you': 'Needs you', done: 'Finished', failed: 'Could not go on' }, several: (count: number) => `${count} chats`, trial: '' };
  const phone = {
    id: 'p', address: '', origin: 'https://flujo.example', name: 'Pixel', since: 0, choices: usual, owner: open, from: 0,
    told: { 'w/a': 1, 'w/b': 1, 'w/c': 1 }, shown: { 'w/a': ['w/a'], 'w/b': ['w/b'], 'w/c': ['w/c'] },
  };
  const about = (chat: string, at: number) => ({ key: `w/${chat}`, chat, title: chat, workspace: 'w', state: 'needs-you' as const, at });
  const now = (...news: ReturnType<typeof about>[]) => ({ news, newestAt: 5, waiting: news.length });

  it('takes several messages back with one, and only once the person stopped using FLUJO', () => {
    expect(nextFor(phone, now(about('c', 1)), 200, words, 100)).toEqual({ again: 200 });
    expect(nextFor(phone, now(about('c', 1)), 100, words, 100).tell).toMatchObject({
      message: { close: ['w/a', 'w/b'], waiting: 1 }, after: { shown: { 'w/c': ['w/c'] } },
    });
  });

  it('takes messages back together with the next one', () => {
    const { tell } = nextFor(phone, now(about('c', 1), about('d', 5)), 0, words, 100);
    expect(tell).toMatchObject({
      message: { notification: { tag: 'w/d' }, close: ['w/a', 'w/b'] }, after: { shown: { 'w/c': ['w/c'], 'w/d': ['w/d'] } },
    });
    expect(tell!.topic).toBe('w/d w/a w/b');
  });

  it('is told by FLUJO about something deleted that has no name any more', () => {
    const { tell } = nextFor({ ...phone, shown: {} }, now({ ...about('d', 5), title: '' }), 0, words, 100);
    expect(tell).toMatchObject({ message: { notification: { title: 'FLUJO', body: 'Needs you' } } });
  });

  it('hears of new things although a clock was wrong once', () => {
    const { from: _new, ...fresh } = phone;
    expect(nextFor(fresh, { ...now(about('z', 9_000)), newestAt: 9_000 }, 0, words, 100)).toMatchObject({ changes: { from: 100, told: { 'w/z': 9_000 } } });
  });
});

it('tries again without internet and when the maker is busy, forgets what is no longer true, and repeats nothing after a restart', async () => {
  await register();
  await firstLook();
  answers = [noInternet];
  await asks('a');
  await waitUntil(() => answers.length === 0, { waitingFor: 'the first try' });
  await waitUntil(async () => (await phonesView(EVERYBODY)).phones[0].isWaiting === true, { waitingFor: 'the settings to say it' });
  await chat('a', { status: 'running' });
  await asks('b');
  answers = [() => new Response(null, { status: 429, headers: { 'Retry-After': '1' } })];
  await until(1);
  expect(texts()).toEqual(['Chat b: Needs you']);
  await waitUntil(async () => !('isWaiting' in (await phonesView(EVERYBODY)).phones[0]), { waitingFor: 'the settings to say it no more' });

  await restart();
  await startPhones(wordsFor);
  await asks('c');
  await until(2);
  expect(texts()[1]).toBe('Chat c: Needs you');
}, 60_000);

it('says it in the language of the phone', async () => {
  const { state, several, trial } = await wordsFor('de-AT');
  expect(state['needs-you']).toBe('Braucht dich');
  expect(several(1_234)).toContain('1.234');
  expect([several(2), trial].join()).not.toContain('phone.message');
});

it('never holds up a chat for a maker that does not answer, nor the other phones', async () => {
  await register();
  await firstLook();
  const held: Array<() => void> = [];
  const quick = globalThis.fetch;
  globalThis.fetch = ((to: string, init: RequestInit) => to === GOOGLE
    ? new Promise<Response>((resolve) => { held.push(() => resolve(taken())); }) : quick(to, init)) as typeof fetch;
  await register(APPLE);
  await firstLook();
  await asks('a');
  await waitUntil(() => held.length === 1, { waitingFor: 'the slow maker' });
  await until(1);
  const before = Date.now();
  await asks('b');
  expect(Date.now() - before).toBeLessThan(1_000);
  await until(2);
  held.forEach((answer) => answer());
}, 30_000);

it('forgets a phone its maker reports gone, and one that is turned off', async () => {
  await register();
  const apple = await register(APPLE);
  await firstLook();
  globalThis.fetch = (async (to: string) => new Response(null, { status: to === GOOGLE ? 410 : 201 })) as typeof fetch;
  await asks('a');
  await waitUntil(async () => (await phonesView(EVERYBODY)).phones.length === 1, { waitingFor: 'the phone to leave', timeoutMs: 10_000 });
  expect((await phonesView(EVERYBODY)).phones[0].id).toBe(apple);
  await removePhone(apple, 'somebody-else');
  expect((await phonesView(EVERYBODY)).phones).toHaveLength(1);
  await removePhone(apple, EVERYBODY);
  expect((await phonesView(EVERYBODY)).phones).toEqual([]);
}, 30_000);

it('keeps one row for a phone whose browser gave out a new address, and shows a trial', async () => {
  const first = await register();
  await firstLook();
  const id = await registerPhone({ address: { endpoint: `${GOOGLE}-new`, keys }, name: 'Pixel', choices: usual, before: first }, 'https://flujo.example', open);
  expect((await phonesView(EVERYBODY)).phones.map((phone) => phone.id)).toEqual([id]);
  expect(await tryPhone(id, EVERYBODY)).toEqual({ state: 'taken' });
  expect(texts()).toEqual(['FLUJO: This is how FLUJO tells you.']);
  expect(await tryPhone(first, EVERYBODY)).toBeUndefined();
}, 30_000);

it('hears of all workspaces, also of one made later where a chat asks in its first moment', async () => {
  await register();
  await firstLook();
  await createWorkspace('shop');
  await runWithWorkspace('shop', async () => {
    const moment = jest.spyOn(Date, 'now').mockReturnValue(Date.now());
    await loadConversationMarks();
    await asks('far').finally(() => moment.mockRestore());
  });
  await until(1);
  expect(sent[0].message.notification.navigate).toBe('https://flujo.example/chat?workspace=shop&conversation=far');
}, 30_000);

it('sends nothing from a copy of the folder at another place, and keeps the secrets sealed', async () => {
  await register();
  await firstLook();
  const file = path.join(dataDir, 'fleet', 'phones.json');
  const saved = await fs.readFile(file, 'utf8');
  for (const secret of [GOOGLE, keys.p256dh, keys.auth, 'BEGIN PRIVATE KEY']) expect(saved).not.toContain(secret);
  await restart();
  const other = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-phones-copy-'));
  await fs.cp(dataDir, other, { recursive: true });
  process.env.FLUJO_DATA_DIR = other;
  expect((await phonesView(EVERYBODY)).phones).toEqual([]);
  process.env.FLUJO_DATA_DIR = dataDir;
  expect((await phonesView(EVERYBODY)).phones).toHaveLength(1);
  await fs.rm(other, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}, 30_000);

it('ends with the session that turned it on', async () => {
  await registerPhone({ address: { endpoint: GOOGLE, keys }, name: 'Pixel', choices: usual }, 'https://flujo.example', { ...open, session: 'mine' });
  await register(APPLE);
  await forgetPhonesOf(({ session }) => session === 'mine');
  expect((await phonesView(EVERYBODY)).phones).toHaveLength(1);
}, 30_000);

it('lets a person sign out while the list of phones cannot be changed, and takes the phone off later', async () => {
  await registerPhone({ address: { endpoint: GOOGLE, keys }, name: 'Pixel', choices: usual }, 'https://flujo.example', { ...open, session: 'mine' });
  let isBroken = true;
  await forgetPhonesOf(({ session }) => {
    if (isBroken) throw new Error('The disk is full.');
    return session === 'mine';
  });
  isBroken = false;
  await waitUntil(async () => (await phonesView(EVERYBODY)).phones.length === 0, { waitingFor: 'the phone to be forgotten', timeoutMs: 15_000 });
}, 30_000);
