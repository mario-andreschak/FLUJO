/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import { addNote, atRest, fieldOf, flujo, found, from, gone, isThinkingAbout, makeAgent, open, press, roleOf, sheetIsClosed, tab, type, undo, words } from '../helpers/agentPages';
import { fireEvent, screen } from '@testing-library/react';
import { chooseOption } from '../helpers/chooseOption';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

describe('an agent with memory on its pages', () => {
  it('is not lost when it is left unfinished, and is made from where it stopped after a restart', async () => {
    await open('/flows?new=memory');
    await type('Name', 'Una');
    await type('What is it there for?', 'Waters the plants.');
    await press('Close');
    await words(/Not finished/);
    await flujo.restart();
    await open('/flows?show=memory');
    await press(/Go on/);
    await waitUntil(async () => (await fieldOf('Name')).value === 'Una', { waitingFor: 'the name that was typed' });
    expect(await fieldOf('What is it there for?')).toHaveValue('Waters the plants.');
    await press('Create');
    await roleOf('heading', 'Una');
    await words('Waters the plants.');
  });

  it('keeps notes that are corrected, brought back and kept always in mind, and answers with what they say now', async () => {
    const page = await makeAgent('Ada', 'Keeps the lab notes.');
    await tab('Memory');
    await addNote('The freezer stands in room 7.');
    await words('Remembered (1)');
    await from(/^More for The freezer/, 'Keep always in mind');
    await words('Always in mind (1)');
    fireEvent.click(await roleOf('link', /^The freezer stands/));
    await type(/What should it know/, 'The freezer stands in room 9.');
    await press('Close');
    await words('The freezer stands in room 9.');
    await flujo.restart();
    await open(`${page}?area=memory`);
    await words('Always in mind (1)');
    fireEvent.click(await roleOf('link', /^The freezer stands/));
    await press('Earlier texts (1)');
    await press('Bring back');
    await waitUntil(async () => (await fieldOf(/What should it know/)).value === 'The freezer stands in room 7.', { waitingFor: 'the earlier text in the field' });
    await press('Close');
    await from(/^More for The freezer/, 'Forget');
    await words('Forgotten (1)');
    await undo('1 note forgotten');
    await words('Always in mind (1)');
    await sheetIsClosed();
    await press('Add a note');
    await type(/What should it know/, 'Half a note');
    await press('Close');
    await undo('The note was not added');
    expect(await fieldOf(/What should it know/)).toHaveValue('Half a note');
    await type(/What should it know/, '');
    await press('Close');

    await press('Chat');
    const chat = await found(() => new URLSearchParams(window.location.search).get('conversation'), 'its chat');
    await flujo.api().sendMessage(chat, { clientId: 'ada', text: 'Remember that the lab closes at six.', when: 'now' });
    await isThinkingAbout('the lab closes at six');
    expect(flujo.ai.told.at(-1)).toContain('The freezer stands in room 7.');
    expect(flujo.ai.told.at(-1)).not.toContain('room 9');
    const note = { kind: 'semantic', scope: 'persona', confidence: 0.9, importance: 0.8 };
    await flujo.ai.goOn('the lab closes at six', [
      { name: 'remember', args: { ...note, content: 'The lab closes at six.', user_words: 'Remember that the lab closes at six.' } },
      { name: 'remember', args: { ...note, content: 'The person works late.' } },
      { name: 'remember', args: { ...note, content: 'The person likes tea.' } },
    ]);
    await isThinkingAbout('The person likes tea.');
    flujo.ai.finishAll();
    await atRest();
    await open(`${page}?area=memory`);
    await words(/the lab closes at six/);
    await words('Have a look (2)');
    await from(/^More for The person likes tea/, 'Forget');
    await words('Have a look (1)');
    await undo('1 note forgotten');
    await words('Have a look (2)');
    await press('Choose all');
    await press('Keep (2)');
    await gone(/^Have a look/);
    await words('The person likes tea.');
  });

  it('keeps a note for a time, shows what says the opposite, and saves a correction whose first request got lost', async () => {
    await makeAgent('Dot', 'Knows the prices.');
    await tab('Memory');
    await press('Add a note');
    await type(/What should it know/, 'Discount is 10 percent.');
    await press('Only true for a time');
    await type('From', '2031-01-05');
    await type('Until', '2031-01-02');
    await words('The end lies before the beginning.');
    await type('Until', '2031-02-02');
    fireEvent.click(await roleOf('button', 'Add a note', await roleOf('dialog', 'Add a note')));
    await sheetIsClosed();
    await words(/from Jan 5.*until Feb 2/);
    await addNote('The discount is 10 percent.');
    await words('Remembered (2)');
    fireEvent.click(await roleOf('link', /^Discount is 10/));
    await type(/What should it know/, 'Discount is 12 percent.');
    flujo.way.cuts.push({ way: 'there', share: 0 });
    await press('Close');
    await words('Discount is 12 percent.');
    await words(/Says the opposite: “The discount is 10 percent\.”/);
    await type('Search the memory', '12 percent');
    await words('Remembered (1)');
  });

  it('is changed on "Setup", where its parts carry its new name after it was renamed', async () => {
    const page = await makeAgent('Sue', 'Writes letters.');
    await tab('Setup');
    await words(/Sue Main agent/);
    await type('Name', 'Susan');
    await type(/What is it for/, 'Writes short letters.');
    await chooseOption(/What it may learn/, 'Nothing by itself');
    await chooseOption(/Language it answers in/, /Deutsch|German/);
    await words('Saved');
    await open(`${page}?area=setup`);
    await words(/Susan Main agent/);
    expect(await fieldOf(/What is it for/)).toHaveValue('Writes short letters.');
    await words('Nothing by itself');
    expect(screen.queryAllByText(/Sue/)).toEqual([]);
    await press('Add ability');
    await press('Own copy of Agent');
    await from(/More for Agent/, 'Remove');
    await undo(/Agent. removed/);
    await roleOf('button', /More for Agent/);
    await chooseOption(/Is it there for work/, /^Off/);
    await press('Turn on');
    await roleOf('button', 'Chat');
  });

  it('is deleted at once and comes back with everything, from its page and from "Recently deleted"', async () => {
    const page = await makeAgent('Del', 'Goes away.');
    await tab('Memory');
    await addNote('Keep this.');
    await from('More for Del', 'Delete agent');
    await words(/Del. was deleted/);
    await press('Bring it back');
    await words('Keep this.');
    await from('More for Del', 'Delete agent');
    await roleOf('button', 'Bring it back');
    await flujo.restart();
    await open('/flows?show=memory');
    await from('More for this list', /Recently deleted/);
    await press('Restore');
    await words('Nothing was deleted recently.');
    await open(`${page}?area=memory`);
    await words('Keep this.');
  });
});
