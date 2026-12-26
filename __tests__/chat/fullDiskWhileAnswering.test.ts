/** A disk that is full while an agent answers takes nothing of the answer, whether the agent has memory or not. */
import { constants, promises as fs } from 'node:fs';
import { chatWithJim } from '../helpers/chatWithJim';
import { realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();

/** Nothing fits on the disk any more, whatever is written, until the returned function is called. */
function fillDisk(): () => void {
  const real = { open: fs.open, writeFile: fs.writeFile, appendFile: fs.appendFile };
  const full = async () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); };
  fs.writeFile = full;
  fs.appendFile = full;
  fs.open = (async (...what: Parameters<typeof real.open>) => {
    const file = await real.open(...what);
    const [, how = 'r'] = what;
    const isWritten = typeof how === 'string' ? /[wa+]/.test(how) : how & (constants.O_WRONLY | constants.O_RDWR);
    return isWritten ? Object.assign(file, { write: full, writeFile: full, appendFile: full, writev: full }) : file;
  }) as typeof fs.open;
  return () => { Object.assign(fs, real); };
}

const waitingSaves = () => jim.flujo.part<typeof import('@/utils/durableSave')>('utils/durableSave');
const answers = async () => (await jim.open()).messages.filter(({ role }) => role === 'assistant').map(({ content }) => content).filter(Boolean);

describe.each(['an agent', 'an agent with memory'])('with %s', (who) => {
  beforeEach(() => {
    jim.setup = who === 'an agent' ? realSetup : jim.setups.queue;
    jim.flujo.ai.thinks = true;
  });

  it('the answer goes on, says that it is not saved, and is saved once there is room', async () => {
    jim.chat = `full-${who.length}`;
    await jim.send('first');
    await jim.isThinkingAbout('first for Jim');
    const makeRoom = fillDisk();
    try {
      jim.flujo.ai.thinks = false;
      await jim.flujo.ai.goOn('first for Jim', 'All that was said.');
      await waitUntil(async () => (await answers()).length === 1, { waitingFor: 'the answer on the page' });
      await waitUntil(() => waitingSaves().waitingSaves().some(({ id }) => id === jim.chat), { waitingFor: 'the chat to wait for the disk' });
      expect(await answers()).toEqual(['All that was said.']);
    } finally { makeRoom(); }
    await waitingSaves().everythingSaved();
    await jim.isDone();
    await jim.flujo.restart();
    expect(await answers()).toEqual(['All that was said.']);
    expect((await jim.open()).matters).toEqual([]);

    await jim.send('second');
    await waitUntil(async () => (await answers()).length === 2, { waitingFor: 'the next answer' });
    await jim.isDone();
    expect(jim.flujo.ai.told.findLast(text => text.includes('second for Jim'))).toContain('All that was said.');
    expect(await jim.said()).toEqual(['first', 'second']);
  });

  it('a tool at work ends, and the answer after it is whole', async () => {
    jim.chat = `full-tool-${who.length}`;
    await jim.send('first');
    await jim.isThinkingAbout('first for Jim');
    const makeRoom = fillDisk();
    try {
      await jim.flujo.ai.goOn('first for Jim', [{ name: 'list_tools', args: {} }]);
      await jim.isThinkingAbout('list_tools');
      jim.flujo.ai.thinks = false;
      await jim.flujo.ai.goOn('first for Jim', 'Said after the tool.');
      await waitUntil(async () => (await answers()).includes('Said after the tool.'), { waitingFor: 'the answer on the page' });
    } finally { makeRoom(); }
    await waitingSaves().everythingSaved();
    await jim.isDone();
    await jim.flujo.restart();
    expect(await answers()).toEqual(['Said after the tool.']);
  });
});
