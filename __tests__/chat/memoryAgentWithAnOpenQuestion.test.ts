/** What an agent with memory asked in one chat holds up nothing else: he works in his other chats until somebody answers. */
import type { MatterAnswer } from '@/shared/types/chatPage';
import { chatWithJim } from '../helpers/chatWithJim';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const HANGS_MS = 40_000;
const YES = { action: 'answer', answers: [['Yes']] } as const satisfies MatterAnswer;

const jim = chatWithJim();
let tests = 0;
let asking = '';
let other = '';

const matters = async (chat: string) => (await jim.flujo.api().needsYou()).matters.filter(matter => matter.chat === chat);
const isAskedIn = (chat: string) => waitUntil(async () => (await matters(chat)).length === 1, { waitingFor: `the question in ${chat}` });
const talkIn = async (chat: string) => (await jim.flujo.api().openChat(chat, {})).messages.map(({ content }) => content);
const statusOf = async (chat: string) => (await jim.flujo.api().openChat(chat, {})).row.status;
const workIn = async (chat: string) => (await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id))
  .filter(({ flowInput }) => flowInput?.conversationId === chat).at(-1);
const answered = (chat: string) => `\\"Go on with ${chat}?\\" = \\"Yes\\"`;
const answerIn = (chat: string) => `"Go on with ${chat}?" = "Yes"`;

const says = (chat: string) => jim.send(chat, {}, chat);
const works = (chat: string) => jim.isThinkingAbout(`${chat} for Jim`);

async function asksIn(chat: string): Promise<void> {
  await says(chat);
  await jim.flujo.ai.goOn(`${chat} for Jim`, [{ name: 'question', args: { questions: [{ prompt: `Go on with ${chat}?`, options: ['Yes'] }] } }]);
  await isAskedIn(chat);
}

async function answer(chat: string): Promise<void> {
  const [{ id }] = await matters(chat);
  await jim.flujo.api().answerMatter(id, YES);
}

async function goesOnIn(chat: string): Promise<void> {
  await jim.flujo.ai.goOn(answered(chat), `He went on with ${chat}.`);
  await waitUntil(async () => (await talkIn(chat)).at(-1) === `He went on with ${chat}.`, { waitingFor: `the end of ${chat}` });
}

async function isPutAside(chat: string): Promise<void> {
  await waitUntil(async () => (await workIn(chat))?.state === 'waiting', { waitingFor: `his work in ${chat} to be put aside` });
}

async function park(): Promise<void> {
  jim.flujo.part<typeof import('@/backend/execution/flow/runParking')>('backend/execution/flow/runParking').parkRun(asking);
  await isPutAside(asking);
}

const restart = async () => {
  await park();
  await jim.flujo.restart();
};

beforeEach(async () => {
  tests += 1;
  asking = `asking-${tests}`;
  other = `other-${tests}`;
  jim.chat = asking;
  jim.setup = await jim.newJim(asking, { coreFlowRef: 'agent', autonomyLevel: 'locked' });
  jim.flujo.ai.thinks = true;
  await asksIn(asking);
});

const moments: Array<[string, () => Promise<unknown>]> = [
  ['while his run waits', async () => undefined],
  ['when his run was put aside', park],
  ['after a restart', restart],
];

describe.each(moments)('a question of his is open %s', (_when, happens) => {
  beforeEach(happens);

  it('he answers in another chat, and goes on with the answer afterwards', async () => {
    await says(other);
    await jim.flujo.ai.goOn(`${other} for Jim`);
    await waitUntil(async () => (await talkIn(other)).at(-1) === 'Done.', { waitingFor: 'his answer in the other chat' });
    await isAskedIn(asking);
    await answer(asking);
    expect(await matters(asking)).toEqual([]);
    await goesOnIn(asking);
  }, HANGS_MS);

  it('he takes the answer while he works in another chat, and goes on with it when he is done there', async () => {
    await says(other);
    await works(other);
    await answer(asking);
    expect(await matters(asking)).toEqual([]);
    expect(await statusOf(asking)).toBe('running');
    expect((await talkIn(asking)).at(-1)).toContain(answerIn(asking));
    await jim.flujo.api().renameChat(asking, 'Another name');
    expect(jim.flujo.ai.isThinkingAbout(answered(asking))).toBe(false);
    await jim.flujo.ai.goOn(`${other} for Jim`);
    await goesOnIn(asking);
    expect((await jim.flujo.api().openChat(asking, {})).row).toMatchObject({ title: 'Another name', status: 'completed' });
  }, HANGS_MS);

  it('deleting that chat leaves him free, and "Undo" brings the question back', async () => {
    await jim.flujo.api().deleteChats([asking]);
    await says(other);
    await works(other);
    await jim.flujo.api().restoreChats([asking]);
    await isAskedIn(asking);
    await answer(asking);
    await jim.flujo.ai.goOn(`${other} for Jim`);
    await goesOnIn(asking);
  }, HANGS_MS);

  it('Stop there while the answer waits for him ends only that', async () => {
    await says(other);
    await works(other);
    await answer(asking);
    const { run } = await jim.flujo.api().openChat(asking, {});
    await jim.flujo.api().stopChat(asking, { ...(run ? { run: run.id } : {}), messages: [] });
    await waitUntil(async () => (await workIn(asking))?.state === 'cancelled', { waitingFor: 'his work there to be over' });
    expect(jim.flujo.ai.isThinkingAbout(`${other} for Jim`)).toBe(true);
    await jim.flujo.ai.goOn(`${other} for Jim`);
    await jim.isDone();
    expect(await talkIn(asking)).not.toContain(`He went on with ${asking}.`);
    expect((await talkIn(other)).at(-1)).toBe('Done.');
  }, HANGS_MS);
});

it('what comes after the question in the same chat waits for it, and he works on everything else', async () => {
  await jim.send('behind', {}, asking);
  await says(other);
  await jim.flujo.ai.goOn(`${other} for Jim`);
  await waitUntil(async () => (await talkIn(other)).at(-1) === 'Done.', { waitingFor: 'his answer in the other chat' });
  await isPutAside(asking);
  expect(jim.flujo.ai.isThinkingAbout('behind for Jim')).toBe(false);
  expect((await jim.open()).outbox).toEqual([expect.objectContaining({ clientId: 'behind', state: 'waiting' })]);
  await answer(asking);
  await jim.flujo.ai.goOn(answered(asking), 'He went on.');
  await jim.flujo.ai.goOn('behind for Jim');
  await jim.isDone();
  expect(await jim.said()).toEqual([asking, 'behind']);
}, HANGS_MS);

it('asks in two chats, gets both answers while he works in a third one, and goes on in both', async () => {
  const second = `second-${tests}`;
  await asksIn(second);
  await says(other);
  await works(other);
  await answer(second);
  await answer(asking);
  await jim.flujo.ai.goOn(`${other} for Jim`);
  await Promise.all([goesOnIn(asking), goesOnIn(second)]);
}, HANGS_MS);

it('goes on with an answer that he had no time for before FLUJO was closed', async () => {
  await says(other);
  await works(other);
  await answer(asking);
  await jim.flujo.restart();
  expect(await matters(asking)).toEqual([]);
  await waitUntil(() => jim.flujo.ai.isThinkingAbout(answered(asking)) || jim.flujo.ai.isThinkingAbout(`${other} for Jim`), { waitingFor: 'him to go on' });
  jim.flujo.ai.finishAll();
  await jim.isDone();
  expect((await talkIn(asking)).at(-1)).toBe('Done.');
}, HANGS_MS);

it('takes the answer although he is turned off, and goes on once he is turned on', async () => {
  await park();
  await jim.turn('disabled');
  await answer(asking);
  expect(await matters(asking)).toEqual([]);
  expect(jim.flujo.ai.isThinkingAbout(answered(asking))).toBe(false);
  await jim.turn('idle');
  await jim.flujo.goOnWithLeftWork();
  await goesOnIn(asking);
}, HANGS_MS);

it('says that he waits for the person as long as his question is open', async () => {
  const { listPersonaSummaries } = jim.flujo.part<typeof import('@/backend/services/enduringAgents/personaSummary')>('backend/services/enduringAgents/personaSummary');
  await says(other);
  await jim.flujo.ai.goOn(`${other} for Jim`);
  await isPutAside(asking);
  await jim.isDone();
  const { items } = await listPersonaSummaries({ pageSize: 100 });
  expect(items.find(({ id }) => id === jim.setup.answerer.id)).toMatchObject({ status: 'waiting-for-you' });
}, HANGS_MS);
