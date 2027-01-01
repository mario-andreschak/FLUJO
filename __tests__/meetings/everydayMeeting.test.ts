/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../jest.setup.jsdom';
import { newBrowser, openPage, pageSays, press } from '../helpers/pageBesideServer';
import { cleanup, configure, fireEvent, screen, within } from '@testing-library/react';

import { wordsOf } from '../helpers/browserParts';
import { chooseOption } from '../helpers/chooseOption';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

const mockSaved: Blob[] = [];
jest.mock('@/frontend/utils/saveFile', () => ({ saveFile: ({ blob }: { blob: Blob }) => mockSaved.push(blob) }));

jest.setTimeout(60_000);
configure({ asyncUtilTimeout: 20_000 });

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

/** Whoever is asked with these words votes, and says something to it. */
const vote = async (asked: string, choice: 'yes' | 'no') => {
  await waitUntil(() => flujo.ai.isThinkingAbout(asked), { waitingFor: `a vote of ${asked}` });
  const motionId = flujo.ai.told.at(-1)!.split('[Motion ')[1].split(']')[0];
  await flujo.ai.goOn(asked, [{ name: 'meeting_cast_vote', args: { motionId, choice } }]);
  await flujo.ai.goOn(asked, 'I have voted.');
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
    await press(/^Who should answer/);
    await press(/^Agent/, await screen.findByRole('dialog', { name: 'Who should answer' }));
    await fill('Message', 'What speaks against it?');
    await press('Send');
    await allSay('What speaks against it?', 'The neighbor sells pots.', 1);
    await pageSays('The neighbor sells pots.');
    expect(flujo.ai.thinkersAbout('')).toBe(0);
    expect(screen.getByRole('button', { name: /^Who should answer/ }).textContent).toContain('Everybody');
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

  it('is led as chosen, takes only a vote of all, talks in small groups, and is exported with what stayed private', async () => {
    await openChats('/?meeting=');
    const panel = await sheet();
    await fill('What it is about', 'On which day do we open?', panel);
    await fill('Rounds at most', '1', panel);
    await press(/^Agent/, panel);
    await press('Add a second time', panel);
    await press('More', panel);
    await chooseOption('Who leads', 'played');
    await chooseOption('How they lead', 'Also sums up after each round');
    await chooseOption('How they decide', 'All agree');
    await press('Start the meeting', panel);
    await flujo.ai.goOn('frame the question', 'Let us find a day.');
    await flujo.ai.goOn('You are Agent.', [{ name: 'meeting_send_private', args: { to: ['Agent (2)'], content: 'The baker is ill on Monday.' } }]);
    await flujo.ai.goOn('You are Agent.', 'Tuesday.');
    await flujo.ai.goOn('You are Agent (2).', 'Monday.');
    await flujo.ai.goOn('synthesize this discussion round', 'One wants Monday, one wants Tuesday.');
    await flujo.ai.goOn('give the final synthesis', 'It will be Tuesday.');
    await pageSays('All rounds are done. The meeting is over.');
    await press('Details');
    await pageSays('1 round done');
    await press('Put something to the vote');
    await fill('What exactly (if needed)', 'Open on Tuesday');
    await press('Let them vote');
    await vote('You are Agent.', 'yes');
    await vote('You are Agent (2).', 'no');
    await flujo.ai.goOn('synthesize this discussion round', 'No yes of all.');
    await pageSays('Not accepted: 1 for, 1 against, 0 without a vote');

    await waitUntil(() => flujo.ai.isThinkingAbout('No yes of all.'), { waitingFor: 'the last words of who leads' });
    await press('Let some talk among themselves');
    await fill('What they talk about', 'Who bakes?');
    const group = within(await screen.findByRole('group', { name: 'Who is in the group' }));
    for (const name of ['Agent', 'Agent (2)']) fireEvent.click(group.getByText(name));
    await press('Let them talk');
    await flujo.ai.goOn('No yes of all.', 'We stay with Tuesday.');
    for (const words of ['The baker costs too much.', 'My aunt bakes.']) await allSay('You talk among yourselves now', words);
    await pageSays('Agent and Agent (2) are back and tell what came out of it');
    await press('Write a note');
    await fill('Note', 'Ask my sister');
    await press('Keep it');
    await pageSays('Ask my sister');
    fireEvent.click(await screen.findByRole('button', { name: /^Actions for/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Export' }));
    await waitUntil(() => mockSaved.length > 0, { waitingFor: 'the file' });
    const inPrivate = ['The baker is ill on Monday.', 'The baker costs too much.', 'Ask my sister'];
    const file = await wordsOf(mockSaved[0]);
    for (const words of ['It will be Tuesday.', 'My aunt bakes.', ...inPrivate]) expect(file).toContain(words);

    fireEvent.click((await screen.findAllByRole('button', { name: 'New meeting about this' }))[0]);
    const next = await sheet();
    await fill('What it is about', 'And at what time?', next);
    await press('Start the meeting', next);
    await waitUntil(() => flujo.ai.isThinkingAbout('And at what time?'), { waitingFor: 'the next meeting' });
    expect(flujo.ai.told.at(-1)).toContain('It will be Tuesday.');
    for (const words of inPrivate) expect(flujo.ai.told.at(-1)).not.toContain(words);
  });

  it('still votes on what the person puts to the vote while the last ones speak', async () => {
    await openChats('/?meeting=');
    const panel = await sheet();
    await fill('What it is about', 'Do we paint the door?', panel);
    await fill('Rounds at most', '1', panel);
    await press('Start the meeting', panel);
    await waitUntil(() => flujo.ai.thinkersAbout('Do we paint the door?') === 2, { waitingFor: 'both to think' });
    await press('Details');
    await press('Put something to the vote');
    await fill('What exactly (if needed)', 'Paint it blue');
    await press('Let them vote');
    await pageSays('The vote is open');
    await allSay('Do we paint the door?', 'Yes, but when?');
    await vote('You are played.', 'yes');
    await vote('You are Agent.', 'yes');
    await pageSays('Accepted: 2 for, 0 against, 0 without a vote');
  });
});
