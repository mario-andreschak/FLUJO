/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../jest.setup.jsdom';
import { newBrowser, openPage, pageSays, press } from '../helpers/pageBesideServer';
import { cleanup, configure, fireEvent, screen, within } from '@testing-library/react';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(40_000);
configure({ asyncUtilTimeout: 8_000 });

let flujo: RealChatServer;
const openChats = (address: string) => openPage('(chats)/layout', address);
const sheet = () => screen.findByRole('dialog', { name: 'Meeting' });
const fill = async (label: string, words: string, part: HTMLElement = document.body) => {
  const field = await within(part).findByLabelText(label);
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: words } });
  fireEvent.blur(field);
};
/** Everybody who is asked about this says the same. */
const allSay = async (about: string, words: string, count = 2) => {
  await waitUntil(() => flujo.ai.thinkersAbout(about) >= count, { waitingFor: `${count} to be asked about ${about}` });
  for (let asked = 0; asked < count; asked += 1) await flujo.ai.goOn(about, words);
};

beforeEach(async () => {
  newBrowser();
  flujo = await RealChatServer.start();
  flujo.ai.thinks = true;
});

afterEach(async () => {
  cleanup();
  await flujo.close();
});

describe('the first meeting of a person', () => {
  it('begins with a sentence, hears the person, goes on for a round, and leads to another meeting about it', async () => {
    await openChats('/');
    await press(/^Who answers/);
    await press(/^Meeting/);
    const panel = await sheet();
    await fill('What it is about', 'Which name for the tea shop?', panel);
    await fill('Rounds at most', '1', panel);
    await press('Start the meeting', panel);
    await allSay('Which name for the tea shop?', 'Third Pot.');
    await pageSays('All rounds are done. The meeting is over.');

    await fill('Message', 'And for a very small shop?');
    await press('Send');
    await allSay('And for a very small shop?', 'Little Pot.');
    await pageSays('Little Pot.');
    await press('One more round');
    await allSay('And for a very small shop?', 'Tiny Pot.');
    await pageSays('Tiny Pot.');

    await press('Details');
    await press('Write a note');
    await fill('Note', 'Ask my sister');
    await press('Keep it');
    await pageSays('Ask my sister');
    fireEvent.click((await screen.findAllByRole('button', { name: 'New meeting about this' }))[0]);
    const next = await sheet();
    await fill('What it is about', 'And the colors?', next);
    await fill('Rounds at most', '1', next);
    await press('Start the meeting', next);
    await allSay('And the colors?', 'Green.');
    await pageSays('Green.');
    expect(flujo.ai.told.at(-1)).toContain('Tiny Pot.');
    expect(flujo.ai.told.at(-1)).not.toContain('Ask my sister');
  });
});
