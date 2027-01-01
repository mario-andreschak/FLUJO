/** Stop ends the work a person saw, also when FLUJO was restarted in the middle of it and the work goes on under another number. */
import type { ChatSetup, StopChat } from '@/shared/types/chatPage';
import { chatWithJim } from '../helpers/chatWithJim';
import { realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

const jim = chatWithJim();
const meeting: ChatSetup = {
  answerer: { kind: 'meeting', id: 'meeting', name: '' }, apps: [], level: 'never',
  meeting: {
    participants: [{ id: 'ben', name: 'Ben', modelId: 'played' }, { id: 'ada', name: 'Ada', modelId: 'played' }],
    policy: { maxRounds: 1 },
  },
};
const answerers: Array<[string, () => Promise<ChatSetup>]> = [
  ['a chat', async () => realSetup],
  ['a chat with an agent with memory', () => jim.newJim('stopped after a restart')],
  ['a meeting', async () => meeting],
];

const open = (chat: string) => jim.flujo.api().openChat(chat, {});
/** Also at the next look for work that was cut off. */
const nobodyWorksOn = async (chat: string, asked: string) => {
  await waitUntil(async () => (await open(chat)).run === undefined, { waitingFor: 'the work to end' });
  await jim.flujo.goOnWithLeftWork();
  await jim.isDone();
  expect(jim.flujo.ai.isThinkingAbout(asked)).toBe(false);
  const { run, row, messages, setup } = await open(chat);
  expect({ run, status: row.status }).toEqual({ run: undefined, status: 'completed' });
  expect(messages.some(({ content }) => String(content).includes('Done.'))).toBe(false);
  if (setup.answerer.kind === 'meeting') expect((await jim.flujo.api().meeting(chat)).status).toBe('cancelled');
};

async function begin(chat: string, setup: ChatSetup): Promise<{ asked: string; work: StopChat }> {
  const asked = `Count the apples of ${chat}`;
  jim.flujo.ai.thinks = true;
  await jim.flujo.api().sendMessage(chat, { clientId: `first-${chat}`, text: asked, when: 'now', setup });
  await jim.isThinkingAbout(asked);
  return { asked, work: { run: (await open(chat)).run!.id, messages: [`first-${chat}`] } };
}

describe.each(answerers)('%s', (name, setupOf) => {
  let setup: ChatSetup;
  let chat = '';
  let chats = 0;
  beforeAll(async () => { setup = await setupOf(); });
  beforeEach(() => { chat = `${name.replaceAll(' ', '-')}-${chats += 1}`; });

  it('ends when the person pressed Stop while FLUJO was away', async () => {
    const { asked, work } = await begin(chat, setup);
    const restarted = jim.flujo.restart();
    await waitUntil(() => jim.flujo.api().stopChat(chat, work).then(() => true, () => false), { waitingFor: 'FLUJO to hear the Stop' });
    await restarted;
    await nobodyWorksOn(chat, asked);
  });

  it('ends when the page still showed it as it was before the restart', async () => {
    const { asked, work } = await begin(chat, setup);
    await jim.flujo.restart();
    await jim.isThinkingAbout(asked);
    await jim.flujo.api().stopChat(chat, work);
    await nobodyWorksOn(chat, asked);
  });

  it('ends when the page did not know yet that it goes on', async () => {
    const { asked } = await begin(chat, setup);
    await jim.flujo.restart();
    await jim.isThinkingAbout(asked);
    await jim.flujo.api().stopChat(chat, { messages: [] });
    await nobodyWorksOn(chat, asked);
  });
});

it('goes on with what was asked after that work had ended, whenever its Stop comes', async () => {
  const { asked, work } = await begin('late', realSetup);
  await jim.flujo.restart();
  await jim.flujo.ai.goOn(asked);
  await jim.flujo.rest();
  const later = 'Count the pears of late';
  jim.flujo.ai.thinks = true;
  await jim.flujo.api().sendMessage('late', { clientId: 'second', text: later, when: 'now', setup: realSetup });
  await jim.isThinkingAbout(later);
  await jim.flujo.api().stopChat('late', work);
  expect((await open('late')).run).toBeDefined();
  await jim.flujo.ai.goOn(later, 'Seven pears.');
  await jim.flujo.rest();
  expect((await open('late')).messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Seven pears.' });
});
