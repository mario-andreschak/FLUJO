/** A message lies in the inbox of an agent with memory that cannot take it yet, and FLUJO is killed. */
import type { ChatSetup } from '@/shared/types/chatPage';
import { chatWithJim } from '../helpers/chatWithJim';
import { realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();
const choose = (next: ChatSetup) => jim.flujo.api().changeSetup(jim.chat, next);
const talk = async () => (await jim.open()).messages.map(({ content, answeredBy }) => answeredBy ? `${answeredBy.kind}: ${String(content)}` : content);
const isAnsweredOnce = async (...expected: string[]) => {
  jim.flujo.ai.finishAll();
  await jim.isDone();
  expect(await talk()).toEqual(expected);
  expect(await jim.waiting()).toEqual([]);
};
let tests = 0;

beforeEach(() => {
  tests += 1;
  jim.chat = `here-${tests}`;
  jim.setup = jim.setups.queue;
});

const isSentTo = async () => {
  await jim.send('waits');
  await jim.isInHisInbox();
};

describe('because he works in another chat', () => {
  beforeEach(async () => {
    const elsewhere = `elsewhere-${tests}`;
    jim.flujo.ai.thinks = true;
    await jim.send(elsewhere, {}, elsewhere);
    await jim.isThinkingAbout(`${elsewhere} for Jim`);
    await isSentTo();
  });

  it('gets one answer, from whoever was chosen for the chat meanwhile', async () => {
    await choose(realSetup);
    await jim.flujo.restart();
    await jim.isThinkingAbout('waits for Jim');
    await isAnsweredOnce('waits for Jim', 'agent: Done.');
  });

  it('gets one answer, from him, when nobody else was chosen', async () => {
    await jim.flujo.restart();
    await isAnsweredOnce('waits for Jim', 'memory: Done.');
  });
});

describe('because he is turned off', () => {
  beforeEach(async () => {
    await jim.turn('disabled');
    await isSentTo();
  });

  it('gets no answer from him when he finds it before the chat goes on with somebody else', async () => {
    await choose(realSetup);
    jest.spyOn(jim.flujo, 'goOnWithLeftWork').mockResolvedValueOnce(undefined);
    await jim.flujo.restart();
    await jim.turn('idle');
    await waitUntil(async () => (await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id))
      .some(({ state, flowInput }) => state === 'cancelled' && flowInput?.conversationId === jim.chat), { waitingFor: 'him to leave it' });
    expect(await jim.waiting()).toEqual(['waits waiting']);
    await jim.flujo.goOnWithLeftWork({ full: true });
    await isAnsweredOnce('waits for Jim', 'agent: Done.');
  });

  it('does not keep him from what waits for him in another chat', async () => {
    const other = `other-${tests}`;
    const isThere = (state: string) => waitUntil(async () => (await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id))
      .some(entry => entry.state === state && entry.mailboxItemId && entry.flowInput?.conversationId === other), { waitingFor: `the other message to be ${state}` });
    await jim.send(other, {}, other);
    await isThere('queued');
    await choose(realSetup);
    jest.spyOn(jim.flujo, 'goOnWithLeftWork').mockResolvedValueOnce(undefined);
    await jim.flujo.restart();
    await jim.dispatcher().reconcilePersonaFlowDispatches({ waitForIdle: true });
    await jim.turn('idle');
    await isThere('completed');
    await jim.flujo.goOnWithLeftWork({ full: true });
    await isAnsweredOnce('waits for Jim', 'agent: Done.');
  });

  it('gets no answer when the person takes it back after the restart', async () => {
    await jim.flujo.restart();
    await jim.flujo.api().deleteMessage(jim.chat, 'waits');
    await jim.turn('idle');
    await isAnsweredOnce();
  });

  it('is answered in its new words when the person changes it after the restart', async () => {
    await jim.flujo.restart();
    await jim.flujo.api().patchMessage(jim.chat, 'waits', { text: 'Other words' });
    await jim.turn('idle');
    await isAnsweredOnce('Other words', 'memory: Done.');
  });
});
