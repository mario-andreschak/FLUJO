/** @jest-environment node */
/** What a person does with a meeting on the page, all the way to a FLUJO with its real routes, runs and files. Only the AI is played. */
import { createChatStore, type ChatStore } from '@/frontend/chat/store';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { MeetingPlan } from '@/shared/types/meeting';
import { StandInDevice } from '../frontend/chat/standInServer';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(30_000);

let flujo: RealChatServer;
let page: ChatStore;
let leavePage: () => void;
let chat: string;
let meetings = 0;

const meetingOf = (names: string[], maxRounds = 1): MeetingPlan => (
  { participants: names.map((name) => ({ id: name.toLowerCase(), name, flowId: 'agent' })), policy: { maxRounds } });
const setup: ChatSetup = { answerer: { kind: 'meeting', id: 'meeting', name: '' }, apps: [], level: 'never', meeting: meetingOf(['Ada', 'Ben']) };
const talk = async () => (await flujo.api().openChat(chat, {})).messages;
const said = async () => (await talk()).flatMap(({ agentMessage, content }) => (agentMessage ? [`${agentMessage.senderName}: ${String(content)}`] : []));
const isSaid = (line: string) => waitUntil(async () => (await said()).includes(line), { waitingFor: line });
const ends = () => waitUntil(async () => (await flujo.api().openChat(chat, {})).run === undefined, { waitingFor: 'the end of the meeting' });
const problems = () => [...page.getState().problems.keys()];

beforeAll(async () => {
  Object.assign(globalThis, {
    window: Object.assign(new EventTarget(), { location: new URL('http://localhost') }),
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    requestAnimationFrame: setTimeout,
    cancelAnimationFrame: clearTimeout,
  });
  flujo = await RealChatServer.start();
});
afterAll(() => flujo.close());
beforeEach(async () => {
  chat = `meeting-${meetings += 1}`;
  page = createChatStore(flujo.api(), new StandInDevice().storage());
  leavePage = page.start();
  flujo.ai.thinks = true;
  await flujo.api().sendMessage(chat, { clientId: 'first', text: 'Which name fits best?', when: 'now', setup });
  await flujo.ai.goOn('You are Ada', 'Short ones.');
  await isSaid('Ada: Short ones.');
  page.openChat(chat);
  await waitUntil(() => page.getState().chats.get(chat)?.run !== undefined, { waitingFor: 'the page to show the meeting' });
});
afterEach(async () => {
  leavePage();
  flujo.ai.finishAll();
  await flujo.rest();
});

it('stops a meeting in which somebody has spoken, and lets it go on with whoever did not answer', async () => {
  await page.stopChat(chat);
  expect(problems()).toEqual([]);
  await ends();
  flujo.ai.forgetOpen();
  await page.goOnWithMeeting(chat);
  await flujo.ai.goOn('You are Ben', 'Long ones.');
  await ends();
  expect(await said()).toEqual(['Ada: Short ones.', 'Ben: Long ones.']);
});

it('asks somebody again who was taken out and put back while they were thinking', async () => {
  await page.changeSetup(chat, { ...setup, meeting: meetingOf(['Ada'], 2) });
  await page.changeSetup(chat, { ...setup, meeting: meetingOf(['Ada', 'Ben'], 2) });
  await flujo.ai.goOn('You are Ada', 'Still short ones.');
  flujo.ai.finishAll();
  await ends();
  expect(await said()).toEqual(['Ada: Short ones.', 'Ada: Still short ones.', 'Ben: Done.']);
  expect((await talk()).map(({ meetingEvent }) => meetingEvent?.type)).not.toContain('participant:error');
});

it('brings a message of the last round to both, once each', async () => {
  const told = () => flujo.ai.told.filter((asked) => asked.includes('They have to be easy to say.')).length;
  await flujo.api().sendMessage(chat, { clientId: 'second', text: 'They have to be easy to say.', when: 'now' });
  await flujo.ai.goOn('You are Ben', 'Long ones.');
  await flujo.ai.goOn('They have to be easy to say.', 'Then this one.');
  await flujo.ai.goOn('They have to be easy to say.', 'Then that one.');
  await ends();
  expect(told()).toBe(2);
  expect(await said()).toEqual(['Ada: Short ones.', 'Ben: Then this one.', 'Ada: Then that one.']);
});
