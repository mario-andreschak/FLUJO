/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import { askIn, atRest, fieldOf, flujo, from, gone, isThinkingAbout, makeAgent, open, press, roleOf, sheetIsClosed, tab, type, undo, words } from '../helpers/agentPages';
import { fireEvent, screen } from '@testing-library/react';
import { chooseOption } from '../helpers/chooseOption';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

describe('the work of an agent with memory on its pages', () => {
  it('works on its goal, keeps the limits, and is as it was when a stop is taken back', async () => {
    const page = await makeAgent('Gil', 'Runs the shop.');
    await press('Give it a goal');
    await type(/What should it do/, 'Keep the shop tidy');
    await press('Start');
    await flujo.ai.goOn('Keep the shop tidy', [{ name: 'report_activity_outcome', args: { resolution: 'succeeded', summary: 'Swept the floor.', next_action: 'Clean the window' } }]);
    await isThinkingAbout('Swept the floor.');
    flujo.ai.finishAll();
    await atRest();
    await words(/Swept the floor/);
    await tab('Tasks');
    await press('When it ends and how often it works');
    await type(/Break before it goes on/, '30');
    await type(/Times a day, at most/, '5');
    fireEvent.blur(await type(/Times in total, at most/, '7'));
    await words('Saved');
    await press('Pause');
    await words('Paused');
    await from('More for Keep the shop tidy', 'Stop this goal');
    await words('Done and stopped (1)');
    await undo(/was stopped$/);
    await words('Paused');
    await roleOf('button', 'Go on');
    await flujo.restart();
    await open(`${page}?area=tasks`);
    await words('Paused');
    await press('When it ends and how often it works');
    expect(await fieldOf(/Times in total, at most/)).toHaveValue(7);
    expect(await fieldOf(/Times a day, at most/)).toHaveValue(5);
    expect(await fieldOf(/Break before it goes on/)).toHaveValue(30);
    await from('More for Keep the shop tidy', 'Delete');
    await gone('Keep the shop tidy');
    await undo(/Keep the shop tidy.* deleted/);
    await words('Keep the shop tidy');
    flujo.ai.thinks = true;
    await press('Go on');
    await isThinkingAbout('Keep the shop tidy');
  });

  it('says that it waits for an answer as long as it does, also in the list and after a restart', async () => {
    const page = await makeAgent('Quin', 'Paints the house.');
    await askIn('quin', page, 'Paint the door');
    await words('Working');
    expect(screen.queryAllByText(/waits for its turn/)).toEqual([]);
    await flujo.ai.goOn('Paint the door', [{ name: 'question', args: { questions: [{ prompt: 'Which color?', options: ['Red', 'Blue'] }] } }]);
    await words('Waits for your answer');
    await gone('Working');
    await open('/flows?show=memory');
    await roleOf('link', /^Quin.*needs you/i);
    await flujo.restart();
    await open(page);
    await words('Waits for your answer');
    expect(await roleOf('link', 'Open chat')).toHaveAttribute('href', expect.stringContaining('quin'));
    const asked = (await flujo.api().needsYou()).matters.find(({ kind }) => kind === 'question')!;
    await flujo.api().answerMatter(asked.id, { action: 'answer', answers: [['Blue']] });
    await flujo.ai.goOn('Blue', 'Painted it blue.');
    await gone('Waits for your answer');
  });

  it('does its tasks, which are paused, stopped, done and deleted, and each of it can be taken back', async () => {
    await makeAgent('Tom', 'Keeps the house.');
    await tab('Tasks');
    await press('New task');
    await type(/What is to be done/, 'Order the paint');
    await press('Add task');
    await roleOf('dialog', 'Order the paint');
    await press('Close');
    await sheetIsClosed();
    await press('Start');
    await isThinkingAbout('Order the paint');
    await words('Working');
    await press('Pause');
    await words('Paused');
    await press('Go on');
    await isThinkingAbout('Order the paint');
    await words('Working');
    await from('More for Order the paint', 'Stop');
    await words('Done and stopped (1)');
    await undo(/was stopped$/);
    await words('Working');
    await press('Pause');
    await words('Paused');
    await from('More for Order the paint', 'Mark as done');
    await words('Done and stopped (1)');
    await undo(/is done$/);
    await words('Paused');
    await from('More for Order the paint', 'Delete');
    await words(/No tasks yet/);
    await from('More options', /Recently deleted/);
    await press('Restore');
    await words('Order the paint');
  });

  it('shows what it did, also after a restart, and only the chats that are still there', async () => {
    const page = await makeAgent('Hal', 'Answers.');
    for (const [chat, question, answer] of [['peru', 'The capital of Peru?', 'It is Lima.'], ['chile', 'The capital of Chile?', 'It is Santiago.']]) {
      flujo.ai.thinks = true;
      await askIn(chat, page, question);
      await flujo.ai.goOn(question, answer);
      flujo.ai.finishAll();
      await atRest();
    }
    await flujo.restart();
    await open(`${page}?area=history`);
    await words('It is Santiago.');
    await waitUntil(() => screen.queryAllByRole('button', { name: 'Details' }).length === 4, { waitingFor: 'all four entries' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Details' }).at(-1)!);
    await words('What was asked');
    await words('The capital of Peru?');
    await chooseOption('Kind', 'Chat');
    await gone('Looked through a chat for things to remember');
    await type('Since', '2099-12-31');
    await words('Nothing matches.');
    await press('Show all again');
    await words('It is Lima.');
    await waitUntil(() => screen.queryAllByRole('link', { name: 'Open chat' }).length === 4, { waitingFor: 'the ways to the chats' });
    await fetch('/v1/chat/conversations/peru', { method: 'DELETE' });
    await waitUntil(() => screen.queryAllByRole('link', { name: 'Open chat' }).length === 3, { waitingFor: 'the deleted chat to be no longer linked' });
    await words('It is Lima.');
  });
});
