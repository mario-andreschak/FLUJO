/**
 * @jest-environment node
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Worker as NodeWorker, WorkerOptions } from 'node:worker_threads';
import { conversationSearchFiles, conversationStateFile, loadConversationFile } from '@/backend/execution/flow/conversationFiles';
import { appendRawForState, replaceConversationTranscript } from '@/backend/execution/flow/conversationLog';
import { chatSearchOfUrl, searchChats, searchInChat } from '@/backend/execution/flow/conversationSearch';
import { askForChats, closeConversationSearch, startConversationSearch } from '@/backend/execution/flow/conversationSearchWorker';
import { CONVERSATION_SEARCH_WORKER_SOURCE } from '@/backend/execution/flow/conversationSearchWorkerSource';
import { restoreConversations } from '@/backend/execution/flow/conversationTrash';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { removeFromChat } from '@/backend/execution/flow/removeFromChat';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import type { SharedState } from '@/backend/execution/flow/types';
import type { ChatFindAnswer, ChatSearchAnswer } from '@/shared/types/chatPage';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { deleteWorkspace } from '@/backend/services/workspace/workspaceDeletion';
import { plainText } from '@/shared/utils/searchWords';
import { createWorkspace, getWorkspaceDataDir, renameWorkspace, runWithWorkspace } from '@/utils/workspace';
import { addAndSave, keepLogsNextToChats, messageFiles, newChat, restartFlujo, saveChat } from '../helpers/chatOnDisk';

const mockWorkers = { started: [] as NodeWorker[], words: '', node: [] as string[], change: (source: string) => source };
jest.mock('node:worker_threads', () => {
  const actual = jest.requireActual<typeof import('node:worker_threads')>('node:worker_threads');
  return {
    ...actual,
    Worker: class extends actual.Worker {
      constructor(source: string, options: WorkerOptions) {
        super(mockWorkers.change(source), { ...options, stderr: true, execArgv: [...options.execArgv ?? [], ...mockWorkers.node] });
        mockWorkers.started.push(this);
        this.stderr.on('data', words => { mockWorkers.words += words; });
      }
    },
  };
});

const before = process.env.FLUJO_DATA_DIR;
const nobodyStops = new AbortController().signal;
let folder: string, time: number, lastGone = 0;

const says = (id: string, content: unknown, more: Record<string, unknown> = {}): FlujoChatMessage =>
  ({ id, role: 'user', content, timestamp: time += 1000, ...more }) as FlujoChatMessage;
const chat = (id: string, title = id, more: Partial<SharedState> = {}): SharedState => Object.assign(newChat(id), {
  title, createdAt: time, updatedAt: time += 1000, ...more,
});
async function addChat(id: string, contents: unknown[], more: Partial<SharedState> = {}): Promise<SharedState> {
  const state = chat(id, more.title ?? id, more);
  await addAndSave(state, contents.map((content, index) => says(`${id}-${index}`, content)));
  return state;
}

async function wholeAnswer<Answer extends { indexed?: number }>(ask: () => Promise<Answer>): Promise<Answer> {
  for (;;) {
    const answer = await ask();
    if (answer.indexed === undefined) return answer;
    expect(answer.indexed).toBeLessThan(1);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
const search = (q: string, more: Record<string, string> = {}, personas = true): Promise<ChatSearchAnswer> =>
  wholeAnswer(() => searchChats(chatSearchOfUrl(new URLSearchParams({ q, ...more })), personas, nobodyStops));
const found = async (q: string, more: Record<string, string> = {}, personas = true) =>
  (await search(q, more, personas)).hits.map(({ chat: { id } }) => id);
const inChat = async (id: string, q = ''): Promise<ChatFindAnswer> => wholeAnswer(async () =>
  JSON.parse(Buffer.from((await searchInChat(id, q, true, nobodyStops))!).toString('utf8')) as ChatFindAnswer);
const placesIn = async (id: string, q = '') => (await inChat(id, q)).hits.map(({ messageId }) => messageId);

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-search-'));
  process.env.FLUJO_DATA_DIR = folder;
  time = 1_700_000_000_000;
  Object.assign(mockWorkers, { started: [], words: '', node: [], change: (source: string) => source });
  await restartFlujo();
});
afterEach(async () => {
  await closeConversationSearch();
  if (before === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = before;
  await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 });
});
afterAll(keepLogsNextToChats);

const withoutSqlite = () => { mockWorkers.node = ['--no-experimental-sqlite']; };
const withoutTrigrams = () => { mockWorkers.change = source => source.replaceAll('trigram case_sensitive 1', 'no_such_tokenizer'); };
const waysToSearch: Array<[string, () => void]> = [
  ['with the index', () => undefined],
  ['by reading, when Node has no SQLite', withoutSqlite],
  ['by reading, when SQLite cannot take letters apart', withoutTrigrams],
];

describe.each(waysToSearch)('finding chats %s', (_way, prepare) => {
  beforeEach(prepare);

  it('looks in everything that was said and shows the sentence', async () => {
    await addChat('old', ['Hello.', 'We met in Lisbon. The hotel was called Aurora and it was cheap! Later we went home.']);
    await addChat('new', ['The Aurora borealis is a light in the sky.', 'And now something else.']);
    await addChat('other', ['Nothing of interest']);
    const { hits, nextCursor } = await search('aurora');
    expect(hits.map(({ chat: { id }, hit }) => [id, hit!.chat, hit!.messageId, hit!.role, hit!.text])).toEqual([
      ['new', 'new', 'new-0', 'user', 'The Aurora borealis is a light in the sky.'],
      ['old', 'old', 'old-1', 'user', 'The hotel was called Aurora and it was cheap! Later we went home.'],
    ]);
    expect(hits[0].hit!.at).toBeGreaterThan(hits[1].hit!.at);
    expect(nextCursor).toBeUndefined();
  });

  it('puts chats with the words in their title first, each chat once', async () => {
    await addChat('titled', ['The budget is fine'], { title: 'Budget 2026' });
    await addChat('said', ['Our budget, please']);
    const { hits } = await search('budget');
    expect(hits.map(({ chat: { id }, hit }) => [id, hit?.messageId])).toEqual([['titled', undefined], ['said', 'said-0']]);
    expect(await found('budget', { in: 'title' })).toEqual(['titled']);
    expect(await found('budget', { in: 'text' })).toEqual(['said', 'titled']);
  });

  it('needs every word, also inside of longer ones, and a piece in quotation marks as it is', async () => {
    await addChat('both', ['The ship leaves the harbour at noon']);
    await addChat('apart', ['The harbour is full', 'No ship today']);
    expect(await found('harbour ship')).toEqual(['both']);
    expect(await found('arbou noo')).toEqual(['both']);
    expect(await found('"the harbour"')).toEqual(['apart', 'both']);
    expect(await found('"harbour the"')).toEqual([]);
  });

  it('makes no difference between upper and lower case and between letters with and without accents', async () => {
    await addChat('a', ['Der MÜLLER fährt nach São Paulo, İstanbul und Łódź']);
    await addChat('b', ['Muller trinkt CAFE\u0301']);
    expect(await found('müller')).toEqual(['b', 'a']);
    expect(await found('sao paulo')).toEqual(['a']);
    expect(await found('istanbul')).toEqual(['a']);
    expect(await found('café')).toEqual(['b']);
    expect(await found('łodz')).toEqual(['a']);
  });

  it('looks for one or two letters in titles only, in Chinese, Japanese and Korean everywhere', async () => {
    await addChat('latin', ['go to the ox'], { title: 'Animals' });
    await addChat('ox', ['nothing'], { title: 'Oxen' });
    await addChat('ja', ['明日は東京で会議があります。よろしく']);
    await addChat('zh', ['我们去北京吃饭']);
    await addChat('ko', ['내일 서울에서 만나요']);
    expect(await found('ox')).toEqual(['ox']);
    expect(await found('東京')).toEqual(['ja']);
    expect(await found('京')).toEqual(['zh', 'ja']);
    expect(await found('会議があ')).toEqual(['ja']);
    expect(await found('서울')).toEqual(['ko']);
    expect(await found('京東')).toEqual([]);
    expect(await found('   ')).toEqual([]);
  });

  it('knows what tools were given and answered, of very long answers the begin and the end', async () => {
    const state = chat('tools');
    await addAndSave(state, [
      says('ask', 'Where is my parcel?'),
      says('call', null, { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'track_parcel', arguments: '{"number":"XK-4711","deep":{"carrier":"Swiftly"}}' } }] }),
      says('long', `Beginning ${'x '.repeat(40_000)} middlemost ${'y '.repeat(40_000)} ending`, { role: 'tool', tool_call_id: 'c1' }),
      says('answer', [{ type: 'text', text: 'It is in Rotterdam.' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,rotting' } }], { role: 'assistant' }),
    ]);
    expect((await search('xk-4711')).hits[0].hit).toMatchObject({ messageId: 'call', text: 'track_parcel XK-4711 Swiftly' });
    expect(await placesIn('tools', 'beginning')).toEqual(['long']);
    expect(await placesIn('tools', 'ending')).toEqual(['long']);
    expect(await placesIn('tools', 'middlemost')).toEqual([]);
    expect(await placesIn('tools', 'rotterdam')).toEqual(['answer']);
    expect(await found('rotting')).toEqual([]);
  });

  it('shows what a helper said under the chat it helps, and goes there', async () => {
    await addChat('main', ['Look for flights']);
    await addChat('helper', ['Found a flight to Reykjavik'], { parentConversationId: 'main' });
    const { hits } = await search('reykjavik');
    expect(hits).toMatchObject([{ chat: { id: 'main' }, hit: { chat: 'helper', messageId: 'helper-0' } }]);
  });

  it('keeps the filters of the list', async () => {
    await addChat('api', ['The word is walrus'], { source: 'api' });
    await addChat('mine', ['The word is walrus'], { source: 'chat' });
    expect(await found('walrus', { source: 'api' })).toEqual(['api']);
    expect(await found('walrus', { from: String(time + 1) })).toEqual([]);
  });

  it('goes on behind the last hit, from the titles to the text', async () => {
    for (let index = 0; index < 5; index++) await addChat(`said-${index}`, ['One more lighthouse', 'and nothing']);
    for (let index = 0; index < 3; index++) await addChat(`title-${index}`, ['and nothing'], { title: `Lighthouse ${index}` });
    const pages: string[][] = [];
    for (let cursor: string | undefined, more = true; more; more = cursor !== undefined) {
      const answer = await search('lighthouse', { limit: '2', ...(cursor ? { cursor } : {}) });
      pages.push(answer.hits.map(({ chat: { id } }) => id));
      cursor = answer.nextCursor;
    }
    expect(pages.flat()).toEqual(['title-2', 'title-1', 'title-0', 'said-4', 'said-3', 'said-2', 'said-1', 'said-0']);
    expect(pages.every(page => page.length <= 2)).toBe(true);
  });

  it('finds what was said a moment ago, also when the AI was given a summary instead, and not what was taken back', async () => {
    const state = await addChat('alive', ['The first zebra']);
    expect(await found('zebra')).toEqual(['alive']);
    await addAndSave(state, [says('later', 'A giraffe came by')]);
    expect(await found('giraffe')).toEqual(['alive']);
    await replaceConversationTranscript(state, [says('summary', 'They spoke of an okapi')]);
    expect(await found('okapi')).toEqual(['alive']);
    expect(await found('zebra')).toEqual(['alive']);
    const talk = shownMessages(state);
    await appendRawForState(state, removeFromChat(state, talk.slice(0, 1), talk.slice(1)));
    await saveChat(state);
    expect(await found('zebra')).toEqual(['alive']);
    expect(await found('giraffe')).toEqual([]);
    expect(await found('okapi')).toEqual([]);
  });

  it('never finds a chat in the trash, and finds it again when it is brought back', async () => {
    const gone = `gone-${++lastGone}`;
    await addChat(gone, ['The secret is pelican'], { title: 'Pelican' });
    expect(await found('pelican')).toEqual([gone]);
    await deleteConversations([gone], 'never', 'only-these');
    expect(await found('pelican')).toEqual([]);
    expect(await searchInChat(gone, 'pelican', true, nobodyStops)).toBeUndefined();
    expect(await found('pelican', { view: 'deleted' })).toEqual([gone]);
    expect(await found('pelican', { view: 'deleted', in: 'text' })).toEqual([]);
    await restoreConversations([gone], () => true);
    expect(await found('pelican', { in: 'text' })).toEqual([gone]);
  });

  it('finds chats of Personas only for the owner at this machine', async () => {
    await addChat('persona', ['My diary: marmalade'], { personaTargetId: 'p1' });
    expect(await found('marmalade')).toEqual(['persona']);
    expect(await found('marmalade', {}, false)).toEqual([]);
    expect(await searchInChat('persona', 'marmalade', false, nobodyStops)).toBeUndefined();
  });

  it('reads chats of older FLUJOs and what only the log knows after a crash', async () => {
    const old = chat('old-shape');
    old.messages.push(says('kept', 'An old ostrich'));
    await appendRawForState(chat('old-shape'), [
      { type: 'message', message: says('compacted', 'Before the summary: flamingo') },
      { type: 'message', message: old.messages[0] },
      { type: 'message', message: says('steps', 'A helper saw a penguin'), depth: 1 } as never,
    ]);
    await fs.mkdir(path.dirname(conversationStateFile('x')), { recursive: true });
    await fs.writeFile(conversationStateFile('old-shape'), JSON.stringify(old));
    const crashed = await addChat('crashed', ['Saved']);
    await appendRawForState(crashed, [{ type: 'message', message: says('logged', 'Only logged: albatross') }]);
    expect(await found('ostrich')).toEqual(['old-shape']);
    expect(await found('flamingo')).toEqual(['old-shape']);
    expect(await found('penguin')).toEqual([]);
    expect(await found('albatross')).toEqual(['crashed']);
    expect(await placesIn('old-shape')).toEqual(['kept', 'compacted']);
  });

  it('names a message that an older FLUJO saved without an id as the chat does', async () => {
    const old = chat('without-ids');
    old.messages = [says('', 'Hello'), says('', 'Where is the walrus?')].map(message => ({ ...message, id: undefined })) as never;
    await fs.mkdir(path.dirname(conversationStateFile('x')), { recursive: true });
    await fs.writeFile(conversationStateFile('without-ids'), JSON.stringify(old));
    const { messages } = (await loadConversationFile('without-ids'))!;
    expect(await placesIn('without-ids', 'walrus')).toEqual([messages![1].id]);
  });

  it('finds the messages of a lost or damaged message file in the log', async () => {
    const files = (state: SharedState) => path.join(conversationSearchFiles().folders.messages, state.conversationId!);
    const lost = await addChat('lost', ['The lost platypus']);
    const damaged = await addChat('damaged', ['The damaged platypus']);
    await fs.rm(path.join(files(lost), (await messageFiles('lost'))[0]));
    await fs.writeFile(path.join(files(damaged), (await messageFiles('damaged'))[0]), '[{"id":');
    expect(await found('platypus')).toEqual(['damaged', 'lost']);
  });

  it('finds every place in one chat, the newest first, and without words what the person said', async () => {
    const state = chat('long');
    await addAndSave(state, Array.from({ length: 450 }, (_, index) => says(`m-${index}`, `Number ${index} ${index % 100 === 7 ? 'a koala' : ''}`,
      index % 2 ? { role: 'assistant' } : {})));
    await addAndSave(state, [
      says('goal', 'Go on', { goalTurn: 1 }), says('trigger', 'The clock rang', { triggerEvent: {} }),
      says('agent', 'From an agent', { agentMessage: {} }), says('last', 'Really? A koala'),
    ]);
    await addChat('other', ['Another koala']);
    expect(await placesIn('long', 'koala')).toEqual(['last', 'm-407', 'm-307', 'm-207', 'm-107', 'm-7']);
    expect(await placesIn('long', 'ko')).toEqual(['last', 'm-407', 'm-307', 'm-207', 'm-107', 'm-7']);
    const own = await inChat('long');
    expect(own.hits).toHaveLength(226);
    expect(own.hits.slice(0, 2)).toMatchObject([{ messageId: 'last', role: 'user', text: 'Really? A koala' }, { messageId: 'm-448' }]);
    expect(await searchInChat('unknown', 'koala', true, nobodyStops)).toBeUndefined();
  });
});

describe('the index', () => {
  const file = () => conversationSearchFiles().database;
  const rows = async (question: string) => {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file(), { readOnly: true });
    try { return db.prepare(question).all(); } finally { db.close(); }
  };
  const fill = async () => {
    for (let index = 0; index < 30; index++) await addChat(`chat-${index}`, [`Message about penguins ${index}`, 'x'.repeat(500)]);
    expect(await found('penguins')).toHaveLength(30);
    await closeConversationSearch();
  };

  it('says nothing about its own library, and nothing else is hidden with that', async () => {
    mockWorkers.change = source => `${source}\nprocess.emitWarning('Something else');`;
    await addChat('a', ['The first walrus']);
    await found('walrus');
    expect(mockWorkers.words).toContain('Something else');
    expect(mockWorkers.words).not.toMatch(/sqlite/i);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['was deleted', () => fs.rm(path.dirname(file()), { recursive: true })],
    ['was cut short', async () => fs.truncate(file(), Math.floor((await fs.stat(file())).size / 3))],
    ['is something else', () => fs.writeFile(file(), 'This is not an index at all. '.repeat(500))],
    ['is damaged in the middle', async () => {
      const bytes = await fs.readFile(file());
      await fs.writeFile(file(), bytes.fill(7, 4096, bytes.length - 4096));
    }],
    ['was written by a newer FLUJO', async () => {
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(file());
      db.exec('DROP TABLE message; CREATE TABLE message(new_words TEXT); PRAGMA user_version=99');
      db.close();
    }],
  ])('makes itself again when it %s', async (_what, damage) => {
    await fill();
    await damage();
    expect(await found('penguins')).toHaveLength(30);
    expect(await found('penguins 17')).toEqual(['chat-17']);
    await closeConversationSearch();
    expect(await rows('SELECT count(*) AS chats FROM chat WHERE mark IS NOT NULL')).toEqual([{ chats: 30 }]);
    expect(await rows('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
  });

  it('is not read again as a whole after a restart, only what changed meanwhile', async () => {
    await fill();
    await addChat('chat-3', ['Now about toucans']);
    await fs.rm(conversationStateFile('chat-4'));
    await fs.utimes(path.dirname(conversationStateFile('x')), new Date(), new Date());
    const known = await rows('SELECT max(number) AS last FROM part');
    expect(await found('toucans')).toEqual(['chat-3']);
    expect(await found('penguins')).toHaveLength(28);
    await closeConversationSearch();
    const [{ last }] = await rows('SELECT max(number) AS last FROM part');
    expect(Number(last) - Number(known[0].last)).toBeLessThanOrEqual(1);
    expect(await rows("SELECT count(*) AS chats FROM chat WHERE id='chat-4'")).toEqual([{ chats: 0 }]);
  });

  it('holds nothing of a chat any more that was deleted', async () => {
    const gone = `gone-${++lastGone}`;
    await addChat(gone, ['Password: hunter2-pelican']);
    expect(await found('hunter2-pelican')).toEqual([gone]);
    await deleteConversations([gone], 'never', 'only-these');
    await found('hunter2-pelican');
    await closeConversationSearch();
    expect(await rows('SELECT count(*) AS messages FROM message')).toEqual([{ messages: 0 }]);
    expect((await fs.readFile(file())).includes('hunter2-pelican')).toBe(false);
  });

  it('goes on in a new thread when its thread died', async () => {
    await fill();
    expect(await found('penguins 17')).toHaveLength(1);
    await mockWorkers.started.at(-1)!.terminate();
    expect(await found('penguins 17')).toHaveLength(1);
    const asked = found('penguins 17');
    void mockWorkers.started.at(-1)!.terminate();
    expect(await asked).toHaveLength(1);
  });

  it('waits for every chat when it is asked to, but not for one that has no files', async () => {
    await fill();
    const chats = [['nowhere'], ...Array.from({ length: 30 }, (_, index) => [`chat-${index}`])];
    const { hits, indexed } = await askForChats({ words: ['penguins'], chats, limit: Infinity, isWhole: true });
    expect(hits).toHaveLength(30);
    expect(indexed).toBeUndefined();
  });

  it('stops looking when nobody waits for the answer any more', async () => {
    await fill();
    const controller = new AbortController();
    const asked = searchChats(chatSearchOfUrl(new URLSearchParams({ q: 'penguins' })), true, controller.signal);
    controller.abort();
    await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
    expect(await found('penguins')).toHaveLength(30);
  });

  it('lets go of a workspace that gets another name or is deleted, and never makes its folder again', async () => {
    await createWorkspace('first');
    await runWithWorkspace('first', async () => {
      keepLogsNextToChats();
      await addChat('moves', ['The moving walrus']);
      expect(await found('walrus')).toEqual(['moves']);
    });
    await renameWorkspace('first', 'second', closeConversationSearch);
    expect(mockWorkers.started.map(({ threadId }) => threadId)).toEqual([-1]);
    await runWithWorkspace('second', async () => expect(await found('walrus')).toEqual(['moves']));
    await deleteWorkspace('second');
    expect(mockWorkers.started.map(({ threadId }) => threadId)).toEqual([-1, -1]);
    await runWithWorkspace('second', async () => {
      startConversationSearch();
      await closeConversationSearch();
      await expect(fs.stat(getWorkspaceDataDir())).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });
});

it('compares words in the thread the same way as everywhere else', () => {
  const [source] = /function plain\(text\) \{[\s\S]*?\n\}/.exec(CONVERSATION_SEARCH_WORKER_SOURCE)!;
  const plain = new Function(`${source}; return plain;`)() as typeof plainText;
  const signs = Array.from({ length: 0xffff }, (_, code) => String.fromCharCode(code)).join('');
  expect(plain(signs)).toBe(plainText(signs));
  expect(plainText(signs)).toHaveLength(signs.length);
  expect(plainText('ÀÉÎõü ガ 한 Å')).toBe('aeiou ガ 한 a');
});
