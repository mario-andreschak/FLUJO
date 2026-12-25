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

  it('is sent again when his work on it was called off', async () => {
    const entry = (await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id)).find(({ state }) => state === 'queued')!;
    await jim.dispatcher().cancelPersonaFlowDispatchById({ personaId: jim.setup.answerer.id, dispatchId: entry.id, reason: 'Called off.' });
    await waitUntil(async () => (await jim.waiting()).join() === 'waits failed', { waitingFor: 'the message to say so' });
    await jim.flujo.api().patchMessage(jim.chat, 'waits', { when: 'after' });
    jim.flujo.ai.finishAll();
    await jim.isSaid('waits');
  });
});
