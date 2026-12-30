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
import { askForChats, closeConversationSearch, pauseConversationSearch, startConversationSearch } from '@/backend/execution/flow/conversationSearchWorker';
import { CONVERSATION_SEARCH_WORKER_SOURCE } from '@/backend/execution/flow/conversationSearchWorkerSource';
import { deletedChatsMoved, emptyConversationTrash, foldersOfDeletedChats, restoreConversations } from '@/backend/execution/flow/conversationTrash';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { removeFromChat } from '@/backend/execution/flow/removeFromChat';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import type { SharedState } from '@/backend/execution/flow/types';
import { flowService } from '@/backend/services/flow';
import { diskSpaceToKeepFree } from '@/backend/services/storageCare/diskSpace';
import type { ChatFindAnswer, ChatSearchAnswer } from '@/shared/types/chatPage';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { deleteWorkspace, deleteWorkspaceForGood } from '@/backend/services/workspace/workspaceDeletion';
import { plainText } from '@/shared/utils/searchWords';
import { belongsToTalk, isFromPerson } from '@/shared/utils/talkTurns';
import { createWorkspace, getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
import { addAndSave, keepLogsNextToChats, messageFiles, newChat, restartFlujo, saveChat } from '../helpers/chatOnDisk';
import { waitUntil } from '../helpers/waitFor';

const plainWorkers = () => ({
  started: [] as NodeWorker[], words: '', node: [] as string[], limits: {} as WorkerOptions['resourceLimits'], change: (source: string) => source,
});
const mockWorkers = plainWorkers();
jest.mock('node:worker_threads', () => {
  const actual = jest.requireActual<typeof import('node:worker_threads')>('node:worker_threads');
  return {
    ...actual,
    Worker: class extends actual.Worker {
      constructor(source: string, options: WorkerOptions) {
        super(mockWorkers.change(source), {
          ...options, stderr: true, resourceLimits: mockWorkers.limits, execArgv: [...options.execArgv ?? [], ...mockWorkers.node],
        });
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

async function deleteForGood(ids: string[]): Promise<void> {
  await deleteConversations(ids, 'never', 'only-these');
  await emptyConversationTrash(({ id }) => ids.includes(id));
}

async function wholeAnswer<Answer extends { indexed?: number }>(ask: () => Promise<Answer>): Promise<Answer> {
  for (;;) {
    const answer = await ask();
    if (answer.indexed === undefined) return answer;
    expect(answer.indexed).toBeLessThan(1);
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
  Object.assign(mockWorkers, plainWorkers());
  await restartFlujo();
});
afterEach(async () => {
  jest.restoreAllMocks();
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

  it('finds and shows what a person wrote, not the lines FLUJO wrote behind it for the AI', async () => {
    const clock = '[FLUJO] Sent Fri 2026-12-25 18:55 (UTC+00:00)';
    await addChat('sent', [`The hotel was cheap\n\n${clock}\n[FLUJO] Working folder: /home/hotel/secret`]);
    await addChat('about', [`This hotel wrote "${clock}" on the bill`]);
    expect((await search('hotel')).hits.map(({ hit }) => hit!.text)).toEqual([
      `This hotel wrote "${clock}" on the bill`, 'The hotel was cheap',
    ]);
    expect((await search('secret')).hits).toEqual([]);
    expect((await search('sent fri')).hits.map(({ chat: { id } }) => id)).toEqual(['about']);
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

  it('has a helper as a chat of its own for who wants that', async () => {
    await addChat('main', ['Look for flights'], { source: 'chat' });
    await addChat('helper', ['Found a flight to Reykjavik'], { source: 'subflow', parentConversationId: 'main' });
    expect(await found('reykjavik', { helpers: 'own' })).toEqual(['helper']);
    expect(await found('flight', { helpers: 'own' })).toEqual(['helper', 'main']);
    expect(await found('flight', { helpers: 'own', source: 'subflow' })).toEqual(['helper']);
    expect(() => chatSearchOfUrl(new URLSearchParams({ q: 'flight', helpers: 'all' }))).toThrow('"helpers"');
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

  it('tells only the history, which shows it, whose chat it is', async () => {
    await addChat('persona', ['My diary: marmalade'], { personaTargetId: 'p1' });
    await addChat('mine', ['I like marmalade']);
    expect((await search('marmalade', { helpers: 'own' })).hits.map(({ persona }) => persona)).toEqual([undefined, { personaId: 'p1' }]);
    expect(JSON.stringify(await search('marmalade'))).not.toContain('p1');
  });

  it('knows a chat by the name of its agent too, below those with the words in their title', async () => {
    jest.spyOn(flowService, 'loadFlows').mockResolvedValue([{ id: 'pilot', name: 'Travel Pilot', nodes: [], edges: [] }]);
    await addChat('titled', ['Hello'], { title: 'The pilot is late', flowId: 'other' });
    await addChat('agent', ['Hello'], { title: 'Holidays', flowId: 'pilot' });
    await addChat('said', ['Ask the pilot'], { flowId: 'other' });
    await addChat('neither', ['Hello'], { flowId: 'other' });
    expect(await found('pilot')).toEqual(['titled', 'agent', 'said']);
    expect(await found('pilot holidays')).toEqual(['agent']);
    expect(await found('pilot', { without: 'title' })).toEqual(['agent', 'said']);
    expect(() => chatSearchOfUrl(new URLSearchParams({ q: 'pilot', without: 'text' }))).toThrow('"without"');
    const first = await search('pilot', { limit: '1' });
    expect(await found('pilot', { cursor: first.nextCursor! })).toEqual(['agent', 'said']);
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

  it('finds a deleted chat only among the deleted ones, by its name and by what was said, until it is brought back', async () => {
    const gone = `gone-${++lastGone}`;
    await addChat(gone, ['The secret is pelican'], { title: 'Birds' });
    expect(await found('pelican')).toEqual([gone]);
    await deleteConversations([gone], 'never', 'only-these');
    const isOnlyAmongDeleted = async () => {
      expect(await found('pelican')).toEqual([]);
      expect(await searchInChat(gone, 'pelican', true, nobodyStops)).toBeUndefined();
      for (const word of ['pelican', 'birds']) expect(await found(word, { view: 'deleted' })).toEqual([gone]);
    };
    await isOnlyAmongDeleted();
    await deletedChatsMoved();
    await isOnlyAmongDeleted();
    await closeConversationSearch();
    await fs.rm(conversationSearchFiles().database, { force: true });
    const trash = (await foldersOfDeletedChats()).get(gone)!;
    const { folders } = conversationSearchFiles();
    const beside = [path.join(folders.logs, `${gone}.jsonl`), path.join(folders.messages, gone)];
    for (const file of beside) await fs.rename(path.join(trash, file), path.join(conversationSearchFiles().home, file));
    await isOnlyAmongDeleted();
    for (const file of beside) await fs.rename(path.join(conversationSearchFiles().home, file), path.join(trash, file));
    await isOnlyAmongDeleted();
    await restoreConversations([gone], () => true);
    expect(await found('pelican', { view: 'deleted' })).toEqual([]);
    expect(await found('pelican', { in: 'text' })).toEqual([gone]);
  });

  it('goes on when a chat is deleted while the search runs', async () => {
    const gone = `gone-${++lastGone}`;
    await addChat(gone, ['The walrus']);
    await addChat('stays', ['The walrus']);
    expect(await found('walrus')).toEqual(['stays', gone]);
    jest.spyOn(flowService, 'loadFlows').mockImplementationOnce(async () => {
      await deleteConversations([gone], 'never', 'only-these');
      return [];
    });
    expect((await found('walrus', { helpers: 'own' }))[0]).toBe('stays');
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
    const { messages } = await loadConversationFile('without-ids', chat('empty'));
    expect(await placesIn('without-ids', 'walrus')).toEqual([messages[1].id]);
  });

  it('finds the messages of a lost or damaged message file in the log', async () => {
    const files = (state: SharedState) => path.join(conversationSearchFiles().home, conversationSearchFiles().folders.messages, state.conversationId!);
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

it('has the same messages in the thread as the chat shows, and the same ones as what the person said', async () => {
  const state = chat('mixed');
  await addAndSave(state, [
    says('own', 'A word'), says('system', 'A word', { role: 'system' }),
    says('notice', 'A word', { flujoNotice: 'interrupted' }), says('goal', 'A word', { goalTurn: 1 }),
    says('trigger', 'A word', { triggerEvent: {} }), says('agent', 'A word', { agentMessage: {} }),
    says('answer', 'A word', { role: 'assistant' }), says('tool', 'A word', { role: 'tool', tool_call_id: 'c1' }), says('last', 'A word'),
  ]);
  await appendRawForState(state, [{ type: 'message', message: says('step', 'A word'), depth: 1 } as never]);
  await saveChat(state);
  const shown = shownMessages(state).filter(belongsToTalk).toReversed();
  expect(shown).toHaveLength(8);
  expect(await placesIn('mixed', 'word')).toEqual(shown.map(({ id }) => id));
  expect(await placesIn('mixed')).toEqual(shown.filter(isFromPerson).map(({ id }) => id));
});

describe.each(waysToSearch)('a chat much larger than the memory of the thread, %s', (_way, prepare) => {
  const filler = 'x'.repeat(1_000_000);
  const PARTS = 60;
  beforeEach(() => {
    prepare();
    mockWorkers.limits = { maxOldGenerationSizeMb: 48 };
  });
  const long = (id: string) => Array.from({ length: PARTS }, (_, at) => says(`${id}-${at}`, `Part ${at} ${filler}${at === PARTS - 1 ? ' walrus' : ''}`));
  const isFoundAtItsEnd = async (id: string) => {
    expect(await found('walrus')).toEqual([id]);
    expect(await placesIn(id, 'walrus')).toEqual([`${id}-${PARTS - 1}`]);
    expect(await placesIn(id, `"Part 7 "`)).toEqual([`${id}-7`]);
    expect(await placesIn(id)).toEqual(Array.from({ length: PARTS }, (_, at) => `${id}-${PARTS - 1 - at}`));
    expect(mockWorkers.started).toHaveLength(1);
  };

  it('is read to its end when an older FLUJO saved it in one file', async () => {
    const file = conversationStateFile('old');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ ...chat('old'), messages: long('old') }));
    await isFoundAtItsEnd('old');
  }, 60_000);

  it('is read to its end when only the log has it', async () => {
    const state = chat('logged');
    await addAndSave(state, [says('first', 'Hello')]);
    const lines = long('logged').map(message => JSON.stringify({ type: 'message', message }));
    const again = long('logged').map((message, at) => JSON.stringify({ type: 'message', message, rewrite: { id: 'r', left: PARTS - 1 - at } }));
    await fs.appendFile(path.join(conversationSearchFiles().home, conversationSearchFiles().folders.logs, 'logged.jsonl'), [...lines, ...again, ''].join('\n'));
    expect(await found('walrus')).toEqual(['logged']);
    expect(await placesIn('logged', 'walrus')).toEqual([`logged-${PARTS - 1}`]);
    expect(mockWorkers.started).toHaveLength(1);
  }, 60_000);

  it('is named when one message alone is too large, and everything else in it is found', async () => {
    await addChat('before', ['The first walrus']);
    await addChat('huge', [`The largest walrus ${'x'.repeat(20_000_000)}`, 'A small seal'], { title: 'The huge one' });
    await addChat('after', ['The last walrus']);
    expect(await search('walrus')).toMatchObject({
      hits: [{ chat: { id: 'after' } }, { chat: { id: 'before' } }], unread: [{ id: 'huge', title: 'The huge one' }],
    });
    expect((await search('seal')).hits.map(hit => hit.chat.id)).toEqual(['huge']);
    expect(await search('seal')).not.toHaveProperty('unread');
    await closeConversationSearch();
    expect(await search('walrus')).toHaveProperty('unread');
    expect(mockWorkers.started).toHaveLength(2);
  }, 60_000);
});

describe('the index', () => {
  const file = () => conversationSearchFiles().database;
  const isThere = () => fs.stat(file()).then(() => true, () => false);
  const holdsChats = (count: number) => rows('SELECT count(*) AS chats FROM chat WHERE mark IS NOT NULL').then(([{ chats }]) => chats === count, () => false);
  const trySoon = (source: string) => source.replace('TRY_AGAIN_MS = 60000', 'TRY_AGAIN_MS = 50');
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
    ['was deleted', () => fs.rm(path.dirname(file()), { recursive: true, maxRetries: 10, retryDelay: 100 })],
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

  it('holds nothing of a chat any more that was deleted for good', async () => {
    const gone = `gone-${++lastGone}`;
    await addChat(gone, ['Password: hunter2-pelican']);
    expect(await found('hunter2-pelican')).toEqual([gone]);
    await deleteForGood([gone]);
    await found('hunter2-pelican');
    await closeConversationSearch();
    expect(await rows('SELECT count(*) AS messages FROM message')).toEqual([{ messages: 0 }]);
    expect((await fs.readFile(file())).includes('hunter2-pelican')).toBe(false);
  });

  it('gives the room of chats that were deleted for good back to the disk', async () => {
    const gone = Array.from({ length: 20 }, () => `gone-${++lastGone}`);
    for (const id of gone) await addChat(id, [`${id} ${'The walrus sleeps on the ice. '.repeat(5_000)}`]);
    await addChat('stays', ['The walrus wakes up']);
    expect(await found('walrus')).toHaveLength(21);
    const [{ page_count: full }] = await rows('PRAGMA page_count');
    await deleteForGood(gone);
    expect(await found('walrus')).toEqual(['stays']);
    await waitUntil(async () => Number((await rows('PRAGMA page_count'))[0].page_count) < Number(full) / 5);
    expect(await found('walrus')).toEqual(['stays']);
  });

  it('goes while the disk is nearly full, and comes back when there is room for it again', async () => {
    const disk = path.join(folder, 'disk.json'), keepFree = await diskSpaceToKeepFree();
    const leave = async (bytes: number) => {
      await fs.writeFile(`${disk}.new`, JSON.stringify({ bavail: Math.floor(keepFree) + bytes, bsize: 1 }));
      await fs.rename(`${disk}.new`, disk);
    };
    mockWorkers.change = source => trySoon(source)
      .replace('fs.statfsSync(path.dirname(database))', `(process.stderr.write('?'), JSON.parse(fs.readFileSync(${JSON.stringify(disk)})))`);
    const timesAsked = () => mockWorkers.words.split('?').length;
    await leave(1024 ** 3);
    await addChat('old', ['The first walrus']);
    expect(await found('walrus')).toEqual(['old']);
    expect(await isThere()).toBe(true);
    await leave(-1_000_000);
    await waitUntil(async () => !await isThere());
    await addChat('new', ['The second walrus']);
    expect(await found('walrus')).toEqual(['new', 'old']);
    await leave(10);
    const before = timesAsked();
    await waitUntil(() => timesAsked() > before + 5);
    expect(await isThere()).toBe(false);
    expect(await found('walrus')).toEqual(['new', 'old']);
    await leave(1024 ** 3);
    await waitUntil(() => holdsChats(2));
    expect(await found('walrus')).toEqual(['new', 'old']);
    expect(mockWorkers.started).toHaveLength(1);
  });

  it('never keeps the last room of a disk that was full before anybody noticed', async () => {
    mockWorkers.change = source => source.replace('PRAGMA journal_mode=WAL;', 'PRAGMA max_page_count=30; PRAGMA journal_mode=WAL;');
    for (let index = 0; index < 5; index++) await addChat(`chat-${index}`, [`The walrus ${'sleeps on the ice '.repeat(2_000)}`]);
    expect(await found('walrus')).toHaveLength(5);
    await waitUntil(async () => !await isThere());
    expect(await found('walrus')).toHaveLength(5);
    expect(await isThere()).toBe(false);
  });

  it('is opened again by itself when it could not be opened', async () => {
    mockWorkers.change = source => trySoon(source).replace('function connect() {',
      "let times = 0;\nfunction connect() {\n  if (times++ < 2) throw Object.assign(new Error('unable to open'), { errcode: 14 });");
    await addChat('a', ['The walrus']);
    startConversationSearch();
    await waitUntil(() => holdsChats(1));
    expect(mockWorkers.started).toHaveLength(1);
  });

  it('reads of a long answer that is not saved yet only what is new', async () => {
    mockWorkers.change = source => `${source}
      const read = fs.readSync;
      fs.readSync = (...given) => { const length = read(...given); process.stderr.write('[read ' + length + ']'); return length; };`;
    const bytesRead = () => [...mockWorkers.words.matchAll(/\[read (\d+)\]/g)].reduce((sum, [, length]) => sum + Number(length), 0);
    const state = await addChat('long', ['Hello']);
    const log = (message: unknown) => appendRawForState(state, [{ type: 'message', message } as never]);
    for (let index = 0; index < 100; index++) await log(says(`step-${index}`, `Step ${index} ${'x'.repeat(10_000)}`, { role: 'assistant' }));
    expect(await placesIn('long', 'step')).toHaveLength(100);
    const before = await rows('SELECT number, name FROM part'), afterwards = bytesRead();
    expect(afterwards).toBeGreaterThan(1_000_000);
    for (let index = 100; index < 110; index++) {
      await log(says(`step-${index}`, `Step ${index}`, { role: 'assistant' }));
      expect(await placesIn('long', 'step')).toHaveLength(index + 1);
    }
    expect((await placesIn('long', 'step')).slice(0, 2)).toEqual(['step-109', 'step-108']);
    expect(bytesRead() - afterwards).toBeLessThan(20_000);
    expect(await rows('SELECT number, name FROM part')).toEqual(before);

    await appendRawForState(state, removeFromChat(state, [], [says('step-50', '')]));
    expect(await placesIn('long', 'step')).not.toContain('step-50');
    const line = JSON.stringify({ type: 'message', message: says('halfway', 'A step that took long') });
    const logFile = path.join(conversationSearchFiles().home, conversationSearchFiles().folders.logs, 'long.jsonl');
    await fs.appendFile(logFile, line.slice(0, 60));
    expect(await placesIn('long', 'step')).toHaveLength(109);
    await fs.appendFile(logFile, `${line.slice(60)}\n`);
    expect((await placesIn('long', 'step'))[0]).toBe('halfway');
  });

  it('misses nothing when two FLUJOs read the same chat at the same time', async () => {
    const host = globalThis as typeof globalThis & { __flujoConversationSearches?: Map<string, unknown> };
    const started = "live.add(number);", readToTheEnd = 'for (const { number } of before) {';
    for (const place of [started, readToTheEnd]) expect(CONVERSATION_SEARCH_WORKER_SOURCE.split(place)).toHaveLength(2);
    await addChat('a', ['The walrus']);
    mockWorkers.change = source => source.replace(started, `${started} while (!sql('SELECT 1 FROM message').get()) await sleep(5);`);
    startConversationSearch();
    const first = host.__flujoConversationSearches!;
    await waitUntil(async () => (await rows('SELECT count(*) AS parts FROM part').catch(() => []))[0]?.parts === 1);

    host.__flujoConversationSearches = new Map();
    mockWorkers.change = source => source.replace(readToTheEnd,
      `for (let turn = 0; turn < 100 && live.has(sql('SELECT part FROM message').get().part); turn++) await sleep(5);\n${readToTheEnd}`);
    expect(await found('walrus')).toEqual(['a']);
    const second = host.__flujoConversationSearches;
    host.__flujoConversationSearches = first;
    expect(await found('walrus')).toEqual(['a']);
    await closeConversationSearch();
    host.__flujoConversationSearches = second;
    expect(await rows('SELECT text FROM message')).toEqual([{ text: 'The walrus' }]);
  });

  it('can be used by two FLUJOs that have the same folder', async () => {
    const host = globalThis as typeof globalThis & { __flujoConversationSearches?: Map<string, unknown> };
    for (let index = 0; index < 30; index++) await addChat(`chat-${index}`, [`Message about penguins ${index}`, 'x'.repeat(2_000)]);
    startConversationSearch();
    const first = host.__flujoConversationSearches!, asFirst = async <T>(ask: () => Promise<T>) => {
      const second = host.__flujoConversationSearches;
      host.__flujoConversationSearches = first;
      try { return await ask(); } finally { host.__flujoConversationSearches = second; }
    };
    host.__flujoConversationSearches = new Map();
    expect(await found('penguins')).toHaveLength(30);
    expect(await asFirst(() => found('penguins'))).toHaveLength(30);
    const gone = `gone-${++lastGone}`;
    await addChat(gone, ['More penguins']);
    expect(await found('penguins')).toHaveLength(31);
    expect(await asFirst(() => found('penguins'))).toHaveLength(31);
    await deleteForGood([gone]);
    expect(await asFirst(() => found('penguins'))).toHaveLength(30);
    expect(await found('penguins')).toHaveLength(30);
    expect(mockWorkers.started).toHaveLength(2);
    await asFirst(closeConversationSearch);
    await closeConversationSearch();
    expect(await rows('SELECT count(*) AS chats, count(DISTINCT id) AS ids FROM chat')).toEqual([{ chats: 30, ids: 30 }]);
    expect(await rows('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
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

  it('lets go of a workspace that is deleted for good, and never makes its folder again', async () => {
    await createWorkspace('first');
    await runWithWorkspace('first', async () => {
      keepLogsNextToChats();
      await addChat('one', ['The walrus']);
      expect(await found('walrus')).toEqual(['one']);
    });
    await deleteWorkspace('first');
    await deleteWorkspaceForGood('first');
    expect(mockWorkers.started.map(({ threadId }) => threadId)).toEqual([-1]);
    await runWithWorkspace('first', async () => {
      const searchAgain = await pauseConversationSearch();
      startConversationSearch();
      await expect(askForChats({ words: ['walrus'], chats: [['one']], limit: 1 })).rejects.toThrow('being closed');
      searchAgain();
      expect(mockWorkers.started).toHaveLength(1);
    });
    await runWithWorkspace('first', async () => {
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
