/** What waits in the chat of an agent with memory that is switched off. */
import { chatWithJim } from '../helpers/chatWithJim';

jest.setTimeout(120_000);

const jim = chatWithJim();

describe.each(['queue', 'related_only'] as const)('a message that waits for him while he is switched off (%s)', policy => {
  let tests = 0;

  beforeEach(async () => {
    tests += 1;
    jim.chat = `off-${policy}-${tests}`;
    jim.setup = jim.setups[policy];
    await jim.send('hello');
    await jim.isSaid('hello');
    await jim.isDone();
    await jim.turn('disabled');
    await jim.send('waits');
    await jim.isInHisInbox();
    await jim.send('second');
    expect(await jim.waiting()).toEqual(['waits waiting', 'second waiting']);
  });
  afterEach(() => jim.turn('idle'));

  it('comes to him once, also after a restart', async () => {
    await jim.flujo.restart();
    expect(await jim.waiting()).toEqual(['waits waiting', 'second waiting']);
    await jim.turn('idle');
    await jim.isSaid('hello', 'waits', 'second');
    await jim.flujo.rest();
    expect(await jim.said()).toEqual(['hello', 'waits', 'second']);
    expect(await jim.waiting()).toEqual([]);
  });

  it('goes on waiting after Stop until the person says something', async () => {
    await jim.flujo.api().stopChat(jim.chat, { messages: ['waits'] });
    await jim.flujo.restart();
    await jim.turn('idle');
    await jim.flujo.rest();
    expect(await jim.said()).toEqual(['hello']);
    expect(await jim.waiting()).toEqual(['waits waiting', 'second waiting']);
    await jim.flujo.api().patchMessage(jim.chat, 'waits', { when: 'now' });
    await jim.isSaid('hello', 'waits', 'second');
  });
});
