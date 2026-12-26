/**
 * "Undo" brings a chat back as it stood when it was deleted: the words of its answer, what it asked, and its work.
 * An agent with memory that is deleted while it answers leaves its words in the chat, and nothing stays at work.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { TrashEntry } from '@/shared/types/trash';
import { chatWithJim } from '../helpers/chatWithJim';
import { realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();
const words = 'Dear Ada, we meet on Mon';
const isShown = (text: string) => waitUntil(async () => JSON.stringify(await jim.open()).includes(text), { waitingFor: `"${text}" in the chat` });
const talk = async () => (await jim.open()).messages.map(({ flujoNotice, content }) => flujoNotice ?? content);

const question = { prompt: 'Which day?', options: ['Monday', 'Friday'] };

const begin = async (chat: string, who: string) => {
  jim.chat = chat;
  jim.setup = who === 'an agent' ? realSetup : await jim.newJim(chat, { autonomyLevel: 'locked' });
  jim.flujo.ai.thinks = true;
  await jim.send('first', { text: `letter ${chat}` });
  await jim.isThinkingAbout(`letter ${chat}`);
};
const remove = async () => {
  expect((await jim.flujo.api().deleteChats([jim.chat])).deleted).toEqual([jim.chat]);
  await waitUntil(() => !jim.flujo.ai.isThinkingAbout(`letter ${jim.chat}`), { waitingFor: 'the AI to be left alone' });
};
const undo = () => jim.flujo.api().restoreChats([jim.chat]);

describe.each(['an agent', 'an agent with memory'])('a chat of %s', who => {
  const name = (test: string) => `${test}-${who.replaceAll(' ', '-')}`;

  it.each(['at once', 'after a restart', 'twice'])('that was answering has its words again and goes on from them (%s)', async when => {
    await begin(name(`answers-${when.replaceAll(' ', '-')}`), who);
    await jim.flujo.ai.begin('letter', words);
    await isShown(words);
    await remove();
    if (when === 'after a restart') await jim.flujo.restart();
    await undo();
    await jim.isThinkingAbout(words);
    if (when === 'twice') {
      await remove();
      await undo();
      await jim.isThinkingAbout(words);
    }
    expect(await talk()).toEqual([`letter ${jim.chat}`, words, 'brought_back']);
    expect((await jim.open()).row.status).toBe('running');
    await jim.flujo.ai.goOn(words, 'day at ten.');
    await jim.isDone();
    expect((await talk()).at(-1)).toBe('day at ten.');
    expect((await jim.open()).row.status).toBe('completed');
  });

  it.each(['at once', 'after a restart'])('that asked the person asks again (%s)', async when => {
    await begin(name(`asks-${when.replaceAll(' ', '-')}`), who);
    await jim.flujo.ai.goOn('letter', [{ name: 'question', args: { questions: [question] } }]);
    const asked = async () => (await jim.flujo.api().needsYou()).matters.filter(({ chat }) => chat === jim.chat);
    await waitUntil(async () => (await asked()).length === 1, { waitingFor: 'the question' });
    const [first] = await asked();
    await remove();
    expect(await asked()).toEqual([]);
    if (when === 'after a restart') await jim.flujo.restart();
    await undo();
    await waitUntil(async () => (await asked()).length === 1, { waitingFor: 'the question again' });
    expect((await asked())[0]).toMatchObject({ id: first.id, text: first.text });
    await jim.flujo.api().answerMatter(first.id, { action: 'answer', answers: [['Monday']] });
    await jim.isThinkingAbout('Monday');
    jim.flujo.ai.finishAll();
    await jim.isDone();
    expect((await talk()).at(-1)).toBe('Done.');
  });
});

it.each(['answers', 'asks'])('an agent with memory that %s when it is deleted leaves its chat at rest, with every word, and it goes on with the agent or with another', async what => {
  await begin(`jim-goes-${what}`, 'an agent with memory');
  if (what === 'answers') {
    await jim.flujo.ai.begin('letter', words);
    await isShown(words);
  } else {
    await jim.flujo.ai.goOn('letter', [{ name: 'question', args: { questions: [question] } }]);
    await waitUntil(async () => (await jim.flujo.api().needsYou()).matters.some(({ chat }) => chat === jim.chat), { waitingFor: 'the question' });
  }
  const gone = await fetch(`/v1/personas/${jim.setup.answerer.id}`, { method: 'DELETE' });
  expect(gone.status).toBe(200);
  expect(await gone.json()).toMatchObject({ counts: { stoppedChats: 1 } });
  const { row, messages } = await jim.open();
  expect(row.status).toBe('completed');
  if (what === 'answers') expect(messages.at(-1)).toMatchObject({ role: 'assistant', content: words });
  expect((await jim.flujo.api().needsYou()).matters.filter(({ chat }) => chat === jim.chat)).toEqual([]);

  if (what === 'answers') {
    const deleted = await (await fetch('/api/trash?kind=persona')).json() as TrashEntry[];
    const entry = deleted.find(({ itemId }) => itemId === jim.setup.answerer.id)!;
    expect((await fetch(`/api/trash/${entry.id}/restore`, { method: 'POST' })).status).toBe(200);
  } else await jim.flujo.api().changeSetup(jim.chat, realSetup);
  await jim.send('second');
  jim.flujo.ai.finishAll();
  await jim.flujo.rest();
  expect((await talk()).at(-1)).toBe('Done.');
});

it('a damaged record of what an agent with memory has to do keeps no deleted chat from going for good', async () => {
  const damaged = path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', 'default-workspace', 'db', 'persona-flow-dispatches', 'damaged.json');
  await fs.mkdir(path.dirname(damaged), { recursive: true });
  await begin('damaged-record', 'an agent');
  jim.flujo.ai.finishAll();
  await jim.isDone();
  await fs.writeFile(damaged, '{ half');
  await jim.flujo.api().deleteChats([jim.chat]);
  const trash = jim.flujo.part<typeof import('@/backend/execution/flow/conversationTrash')>('backend/execution/flow/conversationTrash');
  await trash.emptyConversationTrash(() => true);
  expect((await trash.deletedConversations()).size).toBe(0);
  await fs.rm(damaged);
});
