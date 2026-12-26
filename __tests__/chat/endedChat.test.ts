/** Work that ended before it was done: the chat says why, and goes on where it stopped when the person wants that. */
import fs from 'node:fs/promises';
import { matterOfEnd, type SendMessage } from '@/shared/types/chatPage';
import { summarizeConversation } from '@/backend/execution/flow/summarizeConversation';
import type { SharedState } from '@/backend/execution/flow/types';
import type { StorageKey } from '@/shared/types/storage';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

let flujo: RealChatServer;
let chat: string;
let chats = 0;
beforeAll(async () => { flujo = await RealChatServer.start(); });
afterAll(() => flujo.close());
beforeEach(() => { chat = `ended-${chats += 1}`; });
afterEach(async () => {
  flujo.ai.finishAll();
  await flujo.rest();
});

const send = (clientId: string, more: Partial<SendMessage> = {}) =>
  flujo.api().sendMessage(chat, { clientId, text: `${clientId} of ${chat}`, when: 'after', setup: realSetup, ...more });
const open = () => flujo.api().openChat(chat, { limit: 1_000 });
const talk = async () => (await open()).messages.map(({ role, id }) => role === 'user' ? id : role);
const answer = (action: string) => flujo.api().answerMatter(matterOfEnd(chat), { action });
const isWorkingOn = (clientId: string) =>
  waitUntil(() => flujo.ai.isThinkingAbout(`${clientId} of ${chat}`), { waitingFor: `the AI to think about ${clientId}` });
const has = (status: string) => waitUntil(async () => {
  const { row } = await open();
  return row.status === status && !row.run;
}, { waitingFor: `the chat to be ${status}` });
const askedSomewhere = async () => (await flujo.api().needsYou()).matters.filter(matter => matter.chat === chat);

async function failsWith(message: string): Promise<void> {
  flujo.ai.refusesWith = message;
  await send('first');
  await has('error');
  await flujo.rest();
}

it('asks how it goes on after an error, everywhere the same, and tries again without a new message', async () => {
  await failsWith('Your key is not valid.');
  const { row, matters } = await open();
  expect(row).toMatchObject({ waitingFor: 'decision', waitingSince: expect.any(Number), lastError: { message: expect.stringContaining('Your key is not valid.') } });
  expect(matters).toEqual([expect.objectContaining({
    id: matterOfEnd(chat), kind: 'decision', source: 'chat', chat, askedAt: row.waitingSince, actions: ['retry', 'put-away'],
    options: expect.objectContaining({ error: expect.objectContaining({ httpStatus: 400, message: row.lastError!.message }) }),
  })]);
  expect(await askedSomewhere()).toEqual(matters);

  flujo.ai.thinks = true;
  await answer('retry');
  await answer('retry');
  await isWorkingOn('first');
  expect((await open()).row).not.toHaveProperty('waitingFor');
  expect(await askedSomewhere()).toEqual([]);
  const asked = flujo.ai.told.length;
  flujo.ai.finishAll();
  await has('completed');
  await flujo.rest();
  expect(await talk()).toEqual(['first', 'assistant']);
  expect(flujo.ai.told).toHaveLength(asked);
  expect((await open()).row).not.toHaveProperty('lastError');
});

it('says anew what is wrong when it fails again', async () => {
  await failsWith('No money.');
  flujo.ai.refusesWith = 'Still no money.';
  await answer('retry');
  await waitUntil(async () => (await open()).row.lastError?.message.includes('Still no money.') ?? false, { waitingFor: 'the second error' });
  await flujo.rest();
  expect((await askedSomewhere()).map(({ text }) => text)).toEqual([expect.stringContaining('Still no money.')]);
});

it('asks still after a restart, and what waited behind the error goes out once the work is done', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await send('second');
  flujo.ai.refusesWith = 'Too long.';
  await flujo.ai.goOn(`first of ${chat}`, [{ name: 'question', args: { questions: [{ prompt: 'Go on?', options: ['Yes'] }] } }]);
  await waitUntil(async () => (await open()).matters.length === 1, { waitingFor: 'the question' });
  await flujo.api().answerMatter((await open()).matters[0].id, { action: 'answer', answers: [['Yes']] });
  await has('error');
  await flujo.rest();
  await flujo.restart();
  await waitUntil(async () => (await askedSomewhere()).some(({ id }) => id === matterOfEnd(chat)), { waitingFor: 'the chat to be read again' });
  await answer('retry');
  await isWorkingOn('first');
  expect(flujo.ai.told.at(-1)).toContain('Yes');
  await flujo.ai.goOn(`first of ${chat}`);
  await isWorkingOn('second');
});

describe('goes on with one answer', () => {
  const again = { action: 'retry', id: 'one-press' };
  const goOn = () => flujo.api().answerMatter(matterOfEnd(chat), again);
  const timesAsked = () => flujo.ai.told.filter(told => told.includes(`first of ${chat}`)).length;

  let freePlaces = () => {};
  afterEach(() => freePlaces());

  /** Until `freePlaces`, FLUJO has no room for more work. */
  function takeEveryPlace(): void {
    process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '1';
    const place = flujo.part<typeof import('@/backend/execution/flow/runAdmission')>('backend/execution/flow/runAdmission')
      .acquireFlowRunAdmission({ conversationId: 'somebody-else' });
    freePlaces = () => {
      delete process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS;
      place.release();
    };
  }

  describe('that can be taken back', () => {
    const takeBack = () => flujo.api().answerMatter(matterOfEnd(chat), { action: 'take-back', id: again.id });
    const failedAsBefore = async () => {
      const { row, matters } = await open();
      expect(row).toMatchObject({ status: 'error', waitingFor: 'decision', lastError: { message: expect.stringContaining('No money.') } });
      expect(row).not.toHaveProperty('run');
      expect(matters).toEqual([expect.objectContaining({ id: matterOfEnd(chat), actions: ['retry', 'put-away'] })]);
      expect((await flujo.api().list({})).groups.needsYou.map(({ id }) => id)).toContain(chat);
    };

    it('while it waits for a place', async () => {
      await failsWith('No money.');
      takeEveryPlace();
      await goOn();
      await takeBack();
      await failedAsBefore();
      freePlaces();
      await flujo.rest();
      await takeBack();
      await failedAsBefore();
      expect(timesAsked()).toBe(1);
    });

    it('and once it is at work, and the chat can begin again after that', async () => {
      await failsWith('No money.');
      flujo.ai.thinks = true;
      await goOn();
      await isWorkingOn('first');
      await takeBack();
      await failedAsBefore();
      await flujo.restart();
      await waitUntil(async () => (await open()).matters.length === 1, { waitingFor: 'the chat to be read again' });
      await failedAsBefore();
      flujo.ai.forgetOpen();
      flujo.ai.thinks = false;
      await answer('retry');
      await has('completed');
    });

    it('but not once it is done', async () => {
      await failsWith('No money.');
      await goOn();
      await has('completed');
      await flujo.rest();
      await takeBack();
      expect((await open()).row).toMatchObject({ status: 'completed' });
      expect((await open()).row.recovery?.classification).toBe('completed');
    });
  });

  it('and says at once that it does, and what it waits for, when there is no room for the work', async () => {
    await failsWith('No money.');
    takeEveryPlace();
    await goOn();
    const { row, run, matters } = await open();
    expect(run).toMatchObject({ id: 'begins-one-press', waitsFor: 'place' });
    expect(row).toMatchObject({ status: 'running', run: 'begins-one-press' });
    for (const gone of ['waitingFor', 'lastError', 'recovery']) expect(row).not.toHaveProperty(gone);
    expect(matters).toEqual([]);
    expect(await askedSomewhere()).toEqual([]);
    expect((await flujo.api().list({})).groups.working.map(({ id }) => id)).toContain(chat);
    freePlaces();
    await has('completed');
    expect(await talk()).toEqual(['first', 'assistant']);
  });

  it('until it is stopped, also while it waits for a place', async () => {
    await failsWith('No money.');
    takeEveryPlace();
    await goOn();
    await flujo.api().stopChat(chat, { run: 'begins-one-press', messages: [] });
    await has('completed');
    freePlaces();
    await flujo.rest();
    expect((await open()).row).toMatchObject({ recovery: { classification: 'cancelled' } });
    expect(timesAsked()).toBe(1);
  });

  it('and is stopped by whoever saw it begin, also once it is at work', async () => {
    await failsWith('No money.');
    flujo.ai.thinks = true;
    await goOn();
    await isWorkingOn('first');
    expect((await open()).run!.id).toMatch(/^run-/);
    await flujo.api().stopChat(chat, { run: 'begins-one-press', messages: [] });
    await has('completed');
    flujo.ai.forgetOpen();
  });

  it('once, however often that answer arrives, also after the work ended early again', async () => {
    await failsWith('No money.');
    flujo.ai.refusesWith = 'Still no money.';
    await Promise.all([goOn(), goOn()]);
    await waitUntil(async () => (await open()).row.lastError?.message.includes('Still no money.') ?? false, { waitingFor: 'the second error' });
    await flujo.rest();
    await goOn();
    await flujo.rest();
    expect(timesAsked()).toBe(2);
    expect(await askedSomewhere()).toHaveLength(1);
    await answer('retry');
    await has('completed');
    expect(timesAsked()).toBe(3);
  });
});

it('leaves it at that when the person puts the error away, and still goes on later', async () => {
  await failsWith('No money.');
  await answer('put-away');
  const { row, matters } = await open();
  expect(row).toMatchObject({ status: 'completed', recovery: { classification: 'cancelled' } });
  expect(row).not.toHaveProperty('waitingFor');
  expect(matters).toEqual([]);
  expect(await askedSomewhere()).toEqual([]);
  await answer('retry');
  await has('completed');
  await waitUntil(async () => (await talk()).length === 2, { waitingFor: 'the answer' });
});

it('is put away at once although the disk is full, also when the same answer comes again, and stays away', async () => {
  await failsWith('No money.');
  const rename = fs.rename.bind(fs);
  const full = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(to).includes(chat)) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    return rename(from, to);
  });
  const { everythingSaved, waitingSaves } = flujo.part<typeof import('@/utils/durableSave')>('utils/durableSave');
  try {
    for (let time = 0; time < 2; time += 1) await flujo.api().answerMatter(matterOfEnd(chat), { action: 'put-away', id: 'the-same' });
    expect(await askedSomewhere()).toEqual([]);
    expect(waitingSaves()).toEqual([expect.objectContaining({ kind: 'chat', id: chat })]);
  } finally {
    full.mockRestore();
  }
  await everythingSaved();
  await flujo.restart();
  expect(await askedSomewhere()).toEqual([]);
});

it('goes on after Stop, and so does what waits behind it', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await send('second');
  await flujo.api().stopChat(chat, { run: (await open()).run!.id, messages: ['first'] });
  await has('completed');
  await flujo.rest();
  flujo.ai.forgetOpen();
  expect((await open()).matters).toEqual([]);
  await answer('retry');
  await isWorkingOn('first');
  await flujo.ai.goOn(`first of ${chat}`);
  await isWorkingOn('second');
});

it('goes on after FLUJO was closed in the middle of the work, when work is not to go on by itself', async () => {
  const goesOnByItself = (goOnAfterRestart: boolean) =>
    flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend').saveItem('speech_settings' as StorageKey, { goOnAfterRestart });
  await goesOnByItself(false);
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await flujo.restart();
  const { row } = await open();
  expect(row).toMatchObject({ status: 'error', recovery: { classification: 'interrupted' } });
  await answer('retry');
  await isWorkingOn('first');
  await flujo.ai.goOn(`first of ${chat}`);
  await has('completed');
  expect(await talk()).toEqual(['first', 'assistant']);
  await goesOnByItself(true);
});

it('has nothing to go on with while it works or when it is done', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await answer('put-away');
  expect((await open()).run).toBeDefined();
  flujo.ai.finishAll();
  await has('completed');
  await expect(answer('retry')).rejects.toMatchObject({ status: 404 });
  await expect(answer('dance')).rejects.toMatchObject({ status: 400 });
});

it.each<[string, Partial<SharedState>]>([
  ['an automation', { source: 'schedule', plannedExecutionId: 'daily', unattended: true }],
  ['a helper', { source: 'subflow', parentConversationId: 'chat' }],
  ['a voice of a meeting', { source: 'chat', meetingParticipant: {} as SharedState['meetingParticipant'] }],
  ['another program', { source: 'api' }],
])('does not ask the person for the work of %s, and still says why it ended', (_who, more) => {
  const state = { conversationId: 'c', messages: [], status: 'error', lastError: { message: 'No' }, ...more } as unknown as SharedState;
  const summary = summarizeConversation(state, 'c');
  expect(summary).not.toHaveProperty('waitingFor');
  expect(summary.lastError).toEqual({ message: 'No' });
});
