import { withNames, wordsForAddress } from '@/frontend/chat/store';
import { withWords } from '@/frontend/chat/store/mentions';
import { openWindow, settle } from '../../chat/chatWindow';
import { StandInServer } from '../../chat/standInServer';

const checker = wordsForAddress('Invoice checker', '/flows?flow=1');
const invoice = wordsForAddress('Invoice', '/flows?flow=2');

describe('names in a text', () => {
  it('become words with an address, the longest name first and only whole names', () => {
    const mentions = { Invoice: invoice, 'Invoice checker': checker };
    expect(withWords('Ask @Invoice checker, not @Invoice or @Invoices or me@Invoice.', mentions))
      .toBe('Ask [@Invoice checker](/flows?flow=1), not [@Invoice](/flows?flow=2) or @Invoices or me@Invoice.');
  });

  it('that the person changed or took out are plain text', () => {
    expect(withWords('Ask @Invoice chequer', { 'Invoice checker': checker })).toBe('Ask @Invoice chequer');
  });

  it.each(['A [draft] of *mine*', 'C:\\work_dir', '发票 助手', 'What? (new) $& $1'])('come back as they were: %s', name => {
    const mentions = { [name]: wordsForAddress(name, '/chat?conversation=1') };
    const text = `Go on with @${name}, please`;
    expect(withNames(withWords(text, mentions))).toEqual({ text, mentions });
  });
});

it('two things of the same name still lead to two places after they were sent', () => {
  const mentions = {
    Plan: wordsForAddress('Plan', '/chat?conversation=1'), 'Plan (2)': wordsForAddress('Plan', '/chat?conversation=2'),
  };
  const text = 'Compare @Plan with @Plan (2), and @Plan again';
  expect(withNames(withWords(text, mentions))).toEqual({ text, mentions });
});

describe('a message with names', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('goes out with addresses and comes back into the box with names', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.startRun('a');
    const page = await openWindow(server, { chat: 'a' });
    const mentions = { 'Invoice checker': checker };
    page.store.send('a', { text: 'Ask @Invoice checker', mentions, when: 'after' });
    await settle();
    expect(server.talk('a').outbox[0].text).toBe(`Ask ${checker}`);
    await page.store.editMessage('a', page.content()!.outbox[0].clientId);
    await settle();
    expect(page.state().drafts.get('a')).toMatchObject({ text: 'Ask @Invoice checker', mentions });
  });
});
