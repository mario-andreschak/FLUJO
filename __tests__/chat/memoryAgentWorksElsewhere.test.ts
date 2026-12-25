/** What waits in the chat of an agent with memory that works in another chat. */
import { chatWithJim } from '../helpers/chatWithJim';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();

describe.each(['queue', 'related_only'] as const)('a message that waits for him while he works elsewhere (%s)', policy => {
  let elsewhere: string;
  let tests = 0;

  beforeEach(async () => {
    tests += 1;
    jim.chat = `here-${policy}-${tests}`;
    elsewhere = `elsewhere-${policy}-${tests}`;
    jim.setup = jim.setups[policy];
    jim.flujo.ai.thinks = true;
    await jim.send(elsewhere, {}, elsewhere);
    await jim.isThinkingAbout(`${elsewhere} for Jim`);
    await jim.send('waits');
    await jim.isInHisInbox();
    expect(await jim.waiting()).toEqual(['waits waiting']);
  });

  it('is held by Stop, and he works on in the other chat', async () => {
    await jim.flujo.api().stopChat(jim.chat, { messages: ['waits'] });
    expect(await jim.waiting()).toEqual(['waits waiting']);
    expect(jim.flujo.ai.isThinkingAbout(`${elsewhere} for Jim`)).toBe(true);
    jim.flujo.ai.finishAll();
    await jim.flujo.rest();
    expect(await jim.said()).toEqual([]);
    await jim.send('again');
    await jim.isSaid('again', 'waits');
  });

  it('can be changed and taken back', async () => {
    await jim.send('second');
    await jim.flujo.api().patchMessage(jim.chat, 'waits', { text: 'Other words for Jim' });
    await jim.flujo.api().deleteMessage(jim.chat, 'second');
    await jim.isInHisInbox();
    expect((await jim.open()).outbox).toEqual([expect.objectContaining({ clientId: 'waits', text: 'Other words for Jim', state: 'waiting' })]);
    jim.flujo.ai.finishAll();
    await jim.isSaid('waits');
    await jim.flujo.rest();
    expect(await jim.said()).toEqual(['waits']);
    expect((await jim.open()).messages[0].content).toBe('Other words for Jim');
  });

  describe('in the moment he picks it up', () => {
    type Messages = typeof import('@/backend/execution/flow/chatMessages');

    /** The change has its turn as soon as the message is out of his inbox. True when it came before he read the message. */
    const isInTime = async (change: (messages: Messages) => Promise<unknown>): Promise<boolean> => {
      const { inOutboxLane } = jim.flujo.part<typeof import('@/backend/execution/flow/chatOutboxStore')>('backend/execution/flow/chatOutboxStore');
      const { getPersonaMailboxItem } = jim.flujo.part<typeof import('@/backend/services/enduringAgents/store')>('backend/services/enduringAgents/store');
      const { id } = jim.setup.answerer;
      const { mailboxItemId } = (await jim.dispatcher().listPersonaFlowDispatches(id)).find(({ flowInput }) => flowInput?.conversationId === jim.chat)!;
      const pickedUp = inOutboxLane(jim.chat, () => waitUntil(async () => (await getPersonaMailboxItem(id, mailboxItemId!))!.status !== 'queued',
        { waitingFor: 'him to pick it up' }));
      const changed = change(jim.flujo.part<Messages>('backend/execution/flow/chatMessages')).then(() => true, () => false);
      jim.flujo.ai.finishAll();
      await pickedUp;
      return changed;
    };

    it('is taken back or answered, and the chat goes on', async () => {
      const isTakenBack = await isInTime(({ deleteMessage }) => deleteMessage(jim.chat, 'waits'));
      await jim.send('next');
      await jim.isSaid(...isTakenBack ? [] : ['waits'], 'next');
    });

    it('is answered in its new words or its old ones, and the chat goes on', async () => {
      const isChanged = await isInTime(({ patchMessage }) => patchMessage(jim.chat, 'waits', { text: 'Other words for Jim' }));
      await jim.send('next');
      await jim.isSaid('waits', 'next');
      expect((await jim.open()).messages[0].content).toBe(isChanged ? 'Other words for Jim' : 'waits for Jim');
    });
  });

  it('is sent again when his work on it was called off', async () => {
    const entry = (await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id)).find(({ state }) => state === 'queued')!;
    await jim.dispatcher().cancelPersonaFlowDispatchById({ personaId: jim.setup.answerer.id, dispatchId: entry.id, reason: 'Called off.' });
    await waitUntil(async () => (await jim.waiting()).join() === 'waits failed', { waitingFor: 'the message to say so' });
    await jim.flujo.api().patchMessage(jim.chat, 'waits', { when: 'after' });
    jim.flujo.ai.finishAll();
    await jim.isSaid('waits');
  });
});
