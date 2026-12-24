/**
 * @jest-environment node
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { conversationStateFile } from '@/backend/execution/flow/conversationFiles';
import { listConversationSummaries } from '@/backend/execution/flow/conversationIndex';
import { chatSearchOfUrl, chatsWithText, searchChats, searchInChat } from '@/backend/execution/flow/conversationSearch';
import { askForChats, closeConversationSearch, startConversationSearch } from '@/backend/execution/flow/conversationSearchWorker';
import type { ChatFindAnswer } from '@/shared/types/chatPage';
import { collectAllGarbage } from '../enduringAgents/soak/metrics';
import { addAndSave, keepLogsNextToChats, newChat, says } from '../helpers/chatOnDisk';

/** FLUJO_PERF_TESTS=1: the chats of somebody who used FLUJO for years, and the times they may take. */
const isFull = process.env.FLUJO_PERF_TESTS === '1';
const CHATS = isFull ? 10_000 : 200;
const LONG_CHAT = isFull ? 100_000 : 1_000;
const MESSAGES = 20;
const THE_LAST_ONE_READ = 'long';
const WORDS = ('the agent looked at every file of the project and wrote a report about what it found there while somebody else '
  + 'was still asking for a different answer because yesterday nothing worked as planned and today all machines are busy').split(' ');

const nobodyStops = new AbortController().signal;

function numbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5 | 0;
    return (state >>> 0) / 2 ** 32;
  };
}

async function writeChats(): Promise<void> {
  const next = numbers(7);
  const words = (count: number) => Array.from({ length: count }, () => WORDS[Math.floor(next() * WORDS.length)]).join(' ');
  await fs.mkdir(path.dirname(conversationStateFile('x')), { recursive: true });
  for (let from = 0; from < CHATS; from += 200) {
    await Promise.all(Array.from({ length: Math.min(200, CHATS - from) }, (_, offset) => {
      const chat = from + offset, at = 1_700_000_000_000 + chat * 60_000;
      const messages = Array.from({ length: MESSAGES }, (_unused, index) => ({
        ...says(`m-${chat}-${index}`, `${words(30 + Math.floor(next() * 40))}${index === 7 ? ` ticket-${chat}-end` : ''}`, index % 2 ? 'assistant' : 'user'),
        timestamp: at + index * 1000,
      }));
      const state = { ...newChat(`chat-${chat}`, messages), title: `Report ${chat}`, createdAt: at, updatedAt: at + 30_000 };
      return fs.writeFile(conversationStateFile(state.conversationId!), JSON.stringify(state));
    }));
  }
}

const answerIn = (bytes: Uint8Array | undefined) => JSON.parse(Buffer.from(bytes!).toString('utf8')) as ChatFindAnswer;
/** What the page asks for. */
const search = (q: string) => searchChats(chatSearchOfUrl(new URLSearchParams({ q, view: 'all', helpers: 'own', limit: '50' })), true, nobodyStops);
async function timed<Result>(task: () => Promise<Result>): Promise<{ result: Result; ms: number }> {
  const from = performance.now();
  return { result: await task(), ms: Math.round(performance.now() - from) };
}

beforeAll(async () => {
  keepLogsNextToChats();
  await writeChats();
  await addAndSave(newChat(THE_LAST_ONE_READ), Array.from({ length: LONG_CHAT }, (_, index) =>
    says(`l-${index}`, `Line ${index}${index % 1000 === 500 ? ' of the cartographer' : ' of the talk'}`, index % 2 ? 'assistant' : 'user')));
  await listConversationSummaries();
  collectAllGarbage();
}, 600_000);

it(`builds the index over ${CHATS} chats beside everything else and answers at once`, async () => {
  const loop = monitorEventLoopDelay({ resolution: 1 });
  loop.enable();
  const building = performance.now();
  startConversationSearch();
  const meanwhile: number[] = [];
  for (let indexed: number | undefined = 0; indexed !== undefined;) {
    const { result, ms } = await timed(() => searchInChat('chat-3', 'ticket-3-end', true, nobodyStops));
    expect(answerIn(result)).toMatchObject({ hits: [{ messageId: 'm-3-7' }] });
    meanwhile.push(ms);
    ({ indexed } = await askForChats({ words: ['nobody said this'], chats: [[THE_LAST_ONE_READ]], limit: 1 }));
  }
  const built = Math.round(performance.now() - building);
  loop.disable();
  const blocked = Math.round(loop.max / 1e6);

  const near = CHATS - 1;
  const second = await timed(() => search(`ticket-${near}-end`));
  await closeConversationSearch();
  const first = await timed(() => search(`ticket-${near}-end`));
  for (const { result } of [first, second]) expect(result.hits.map(({ chat }) => chat.id)).toEqual([`chat-${near}`]);
  const everywhere = await timed(() => search('project report'));
  expect(everywhere.result.hits).toHaveLength(50);
  const inEachName = await timed(() => search('report'));
  expect(inEachName.result.hits).toHaveLength(50);
  const ids = Array.from({ length: CHATS }, (_, chat) => `chat-${chat}`);
  const each = await timed(() => chatsWithText(ids, 'project', nobodyStops));
  expect(each.result.size).toBe(CHATS);
  const nobody = await timed(() => chatsWithText(ids, 'project '.repeat(6).trim(), nobodyStops));
  expect(nobody.result.size).toBe(0);
  const shortText = await timed(() => chatsWithText(ids, 'it', nobodyStops));
  expect(shortText.result.size).toBe(CHATS);
  const inLongChat = await timed(() => searchInChat(THE_LAST_ONE_READ, 'cartographer', true, nobodyStops));
  expect(answerIn(inLongChat.result).hits).toHaveLength(LONG_CHAT / 1000);
  const own = await timed(() => searchInChat(THE_LAST_ONE_READ, '', true, nobodyStops));
  expect(answerIn(own.result).hits).toHaveLength(LONG_CHAT / 2);
  await closeConversationSearch();

  const times = {
    built, blocked, slowestMeanwhile: Math.max(...meanwhile), first: first.ms, second: second.ms,
    everywhere: everywhere.ms, inEachName: inEachName.ms, each: each.ms, nobody: nobody.ms, shortText: shortText.ms,
    inLongChat: inLongChat.ms, own: own.ms,
  };
  process.stdout.write(`${CHATS} chats, ms: ${JSON.stringify(times)}\n`);
  if (isFull) {
    expect(times.blocked).toBeLessThanOrEqual(50);
    expect(times.first).toBeLessThan(300);
    expect(times.second).toBeLessThan(300);
    expect(times.everywhere).toBeLessThan(300);
    expect(times.inEachName).toBeLessThan(300);
    expect(times.inLongChat).toBeLessThan(1000);
  }
}, 600_000);
