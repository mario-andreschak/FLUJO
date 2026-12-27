/**
 * What a chat page and its server agreed on (src/shared/types/chatPage.ts). The stand-in, with which the page is tested,
 * and FLUJO itself must both keep it: every test runs against both.
 */
import type { ChatPageApi } from '@/frontend/chat/api';
import { chatNewsAt, isUnread, type ChatPageWord, type ChatSetup, type Positions, type SendMessage } from '@/shared/types/chatPage';
import { turnsCutBy } from '@/shared/utils/talkTurns';
import { StandInNetwork, StandInServer, standInSetup } from '../frontend/chat/standInServer';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(60_000);

interface Tested {
  setup: ChatSetup;
  api(): ChatPageApi;
  /** The agent ends its work on this message. */
  finish(chat: string, text: string): Promise<void>;
  /** The agent asks the person something. */
  ask(chat: string, text: string): Promise<void>;
  restart(): Promise<void>;
  breakStreams(): void;
  close(): Promise<void>;
}

async function standIn(): Promise<Tested> {
  const server = new StandInServer();
  return {
    setup: standInSetup,
    api: () => new StandInNetwork(server).api(),
    finish: async chat => server.finishRun(chat),
    ask: async chat => server.ask(chat, `question-${chat}`, { text: 'Which colour?' }),
    restart: async () => server.restart(),
    breakStreams: () => server.breakStreams(),
    close: async () => server.breakStreams(),
  };
}

async function flujo(): Promise<Tested> {
  const server = await RealChatServer.start();
  server.ai.thinks = true;
  return {
    setup: realSetup,
    api: () => server.api(),
    finish: (_chat, text) => server.ai.goOn(text),
    ask: (_chat, text) => server.ai.goOn(text, [{ name: 'question', args: { questions: [{ prompt: 'Which colour?', options: ['Blue', 'Red'] }] } }]),
    restart: () => server.restart(),
    breakStreams: () => server.way.breakAll(),
    close: () => server.close(),
  };
}

describe.each([['the stand-in', standIn], ['FLUJO', flujo]] as const)('%s keeps the agreement', (_name, start) => {
  let server: Tested;
  let api: ChatPageApi;
  let chat: string;
  let chats = 0;
  beforeAll(async () => {
    server = await start();
    api = server.api();
  });
  afterAll(() => server.close());
  beforeEach(() => { chat = `chat-${chats += 1}`; });

  const message = (clientId: string, more: Partial<SendMessage> = {}): SendMessage =>
    ({ clientId, text: `${clientId} of ${chat}`, when: 'after', ...more });
  const send = (clientId: string, more?: Partial<SendMessage>) => api.sendMessage(chat, message(clientId, more));
  const finish = (clientId: string) => server.finish(chat, `${clientId} of ${chat}`);
  const open = () => api.openChat(chat, {});
  const waiting = async () => (await open()).outbox.map(({ clientId, state }) => `${clientId} ${state}`);
  const said = async () => (await open()).messages.filter(({ role }) => role === 'user').map(({ id }) => id);
  const isSaid = (...ids: string[]) => waitUntil(async () => (await said()).join() === ids.join(), { waitingFor: `${ids.join()} in the talk` });
  const ends = () => waitUntil(async () => (await open()).run === undefined, { waitingFor: 'the end of the work' });
  const works = () => waitUntil(async () => (await open()).run !== undefined, { waitingFor: 'the agent to work' });
  const refused = (work: Promise<unknown>, status: number, text = expect.any(String) as string) =>
    expect(work).rejects.toMatchObject({ status, message: text });

  /** A new chat whose agent works on its first message. */
  async function begin(): Promise<void> {
    await send('first', { setup: server.setup });
    await isSaid('first');
    await works();
  }

  describe('sending', () => {
    it('makes a chat with its first message', async () => {
      const { entry, at } = await send('first', { setup: server.setup });
      expect(entry).toMatchObject({ clientId: 'first', text: `first of ${chat}` });
      expect(at).toEqual({ list: expect.any(Number), chat: expect.any(Number) });
      await isSaid('first');
      const { row, setup, outbox } = await open();
      expect(row).toMatchObject({ id: chat, title: `first of ${chat}` });
      expect(setup).toMatchObject({ answerer: { kind: server.setup.answerer.kind, id: server.setup.answerer.id }, level: server.setup.level });
      expect(outbox).toEqual([]);
      expect((await api.list({})).total).toBeGreaterThan(0);
      await finish('first');
      await ends();
    });

    it('does not make a chat that nobody set up', () => refused(send('first'), 404, 'There is no such chat.'));

    it('takes the same message once, whether it waits or was delivered', async () => {
      await begin();
      const first = await send('second');
      expect((await send('second')).entry).toEqual(first.entry);
      expect(await waiting()).toEqual(['second waiting']);
      expect((await send('first')).entry).toMatchObject({ clientId: 'first', state: 'delivered' });
      await finish('first');
      await isSaid('first', 'second');
      expect((await send('second')).entry).toMatchObject({ clientId: 'second', state: 'delivered' });
      await finish('second');
      await ends();
      expect(await said()).toEqual(['first', 'second']);
    });

    it('lets messages wait for the end of the work, and gives them on one after the other', async () => {
      await begin();
      for (const id of ['second', 'third']) expect((await send(id)).entry).toMatchObject({ state: 'waiting', when: 'after' });
      expect(await waiting()).toEqual(['second waiting', 'third waiting']);
      await finish('first');
      await isSaid('first', 'second');
      expect(await waiting()).toEqual(['third waiting']);
      await finish('second');
      await isSaid('first', 'second', 'third');
      await finish('third');
      await ends();
    });
  });

  describe('a message that waits', () => {
    beforeEach(async () => {
      await begin();
      await send('second');
    });

    it('can be changed, until the agent has it', async () => {
      await api.patchMessage(chat, 'second', { text: `Changed. second of ${chat}` });
      expect((await open()).outbox).toEqual([expect.objectContaining({ text: `Changed. second of ${chat}`, state: 'waiting' })]);
      await finish('first');
      await isSaid('first', 'second');
      expect((await open()).messages.find(({ id }) => id === 'second')?.content).toBe(`Changed. second of ${chat}`);
      await refused(api.patchMessage(chat, 'second', { text: 'Too late' }), 409, 'The agent has this message.');
      await api.patchMessage(chat, 'second', { when: 'now' });
      await refused(api.deleteMessage(chat, 'second'), 409, 'The agent has this message.');
      await finish('second');
      await ends();
    });

    it('can be taken back, and does not come again with a late repeat', async () => {
      await api.deleteMessage(chat, 'second');
      await api.deleteMessage(chat, 'second');
      expect(await waiting()).toEqual([]);
      expect((await send('second')).entry).toMatchObject({ clientId: 'second' });
      expect(await waiting()).toEqual([]);
      await finish('first');
      await ends();
      expect(await said()).toEqual(['first']);
    });

    it('is asked for by its name', async () => {
      await refused(api.patchMessage(chat, 'other', { when: 'now' }), 404, 'There is no such message.');
      await refused(api.deleteMessage(chat, 'other'), 404, 'There is no such message.');
      await finish('first');
      await isSaid('first', 'second');
      await finish('second');
      await ends();
    });

    it('stays after Stop until the person says so', async () => {
      const { run } = await open();
      await api.stopChat(chat, { run: 'another', messages: [] });
      expect((await open()).run?.id).toBe(run!.id);
      await api.stopChat(chat, { run: run!.id, messages: [] });
      await ends();
      await api.stopChat(chat, { run: run!.id, messages: [] });
      expect(await waiting()).toEqual(['second waiting']);
      expect(await said()).toEqual(['first']);
      await api.patchMessage(chat, 'second', { when: 'now' });
      await isSaid('first', 'second');
      await finish('second');
      await ends();
    });

    it('waits on after a restart, with the end of the work that ran', async () => {
      await api.stopChat(chat, { messages: ['first'] });
      await ends();
      await server.restart();
      expect(await waiting()).toEqual(['second waiting']);
      await api.deleteMessage(chat, 'second');
      expect(await said()).toEqual(['first']);
    });
  });

  describe('deleting', () => {
    it('ends what a chat takes, until it comes back', async () => {
      await begin();
      await finish('first');
      await ends();
      expect(await api.deleteChats([chat])).toEqual({ deleted: [chat], kept: [], at: { list: expect.any(Number), matters: expect.any(Number) } });
      await refused(send('second'), 410, 'This chat was deleted.');
      await refused(api.stopChat(chat, { messages: [] }), 410, 'This chat was deleted.');
      expect(await api.restoreChats([chat])).toMatchObject({ at: { list: expect.any(Number) } });
      await send('second');
      await isSaid('first', 'second');
      await finish('second');
      await ends();
    });

    it('holds for a chat whose first message is still on its way', async () => {
      await api.deleteChats([chat]);
      await refused(send('first', { setup: server.setup }), 410, 'This chat was deleted.');
      await refused(api.restoreChats([chat]), 404, 'These chats are not in the trash.');
      await send('first', { setup: server.setup });
      await isSaid('first');
      await finish('first');
      await ends();
    });
  });

  it('gives pages of a talk, and the newest one for a place that is gone', async () => {
    await begin();
    await finish('first');
    await ends();
    for (const id of ['second', 'third', 'fourth']) {
      await send(id);
      await waitUntil(async () => (await said()).includes(id), { waitingFor: id });
      await finish(id);
      await ends();
    }
    const all = (await open()).messages.map(({ id }) => id);
    const ids = ({ messages }: { messages: Array<{ id: string }> }) => messages.map(({ id }) => id);
    const newest = await api.openChat(chat, { limit: 2 });
    expect(ids(newest)).toEqual(all.slice(-2));
    expect(newest).toMatchObject({ before: all.at(-2) });
    expect(newest.after).toBeUndefined();
    const older = await api.messages(chat, { before: newest.before, limit: 1 });
    expect([ids(older), older.before, older.after]).toEqual([[all.at(-3)], all.at(-3), all.at(-3)]);
    expect(older.seq).toBe((await open()).at.chat);
    expect(ids(await api.messages(chat, { after: older.after, limit: 60 }))).toEqual(all.slice(-2));
    for (const page of [await api.openChat(chat, { around: 'gone', limit: 2 }), await api.messages(chat, { before: 'gone', limit: 2 })]) {
      expect(ids(page)).toEqual(all.slice(-2));
    }
    expect(ids(await api.openChat(chat, { around: 'third', limit: 60 }))).toEqual(all);
    const first = await api.messages(chat, { from: 0, limit: 2 });
    expect([ids(first), first.before, first.after]).toEqual([all.slice(0, 2), undefined, all[1]]);
    expect(ids(await api.messages(chat, { from: all.length + 5, limit: 2 }))).toEqual([]);

    const talk = (await open()).messages;
    for (const [index, { id }] of talk.entries()) {
      const { begin, end } = turnsCutBy(at => talk[at], talk.length, index, index + 1);
      const page = await api.messages(chat, index ? { after: talk[index - 1].id, limit: 1 } : { before: talk[1].id, limit: 1 });
      expect([ids(page), page.begin, page.end]).toEqual([[id], begin, end]);
    }
  });

  it('says what the person saw last, when something new came since', async () => {
    const isNews = () => waitUntil(async () => isUnread((await open()).row), { waitingFor: 'news in the list' });
    await begin();
    await finish('first');
    await ends();
    await isNews();
    const { row } = await open();
    await api.markChats([chat], { seenAt: chatNewsAt(row) });
    expect((await open()).seen).toBeUndefined();

    await send('second');
    await isSaid('first', 'second');
    await works();
    expect((await open()).seen).toBeUndefined();
    await finish('second');
    await ends();
    await isNews();
    const { id: messageId, timestamp: at } = (await open()).messages.findLast(({ role }) => role === 'user')!;
    expect((await api.openChat(chat, { limit: 1 })).seen).toEqual({ messageId, at });
    await server.restart();
    expect((await open()).seen).toEqual({ messageId, at });
  });

  it('tells what waits for the person, and takes the first answer', async () => {
    await begin();
    const before = (await api.needsYou()).version;
    await server.ask(chat, `first of ${chat}`);
    await waitUntil(async () => (await open()).matters.length === 1, { waitingFor: 'the question' });
    const [matter] = (await open()).matters;
    expect(matter).toMatchObject({ kind: 'question', chat, text: 'Which colour?' });
    const { version, matters } = await api.needsYou();
    expect(version).toBeGreaterThan(before);
    expect(matters.map(({ id }) => id)).toContain(matter.id);
    expect((await open()).row).toMatchObject({ waitingFor: 'question', waitingText: 'Which colour?' });

    const given = { action: 'answer', answers: [['Red']] } as const;
    const first = await api.answerMatter(matter.id, given as never);
    expect(first).toEqual({ at: { list: expect.any(Number), matters: expect.any(Number) }, answer: given });
    expect(first.at.matters).toBeGreaterThan(version);
    const second = await api.answerMatter(matter.id, { action: 'decline' } as never);
    expect(second.answer).toEqual(given);
    expect((await api.needsYou()).matters.map(({ id }) => id)).not.toContain(matter.id);
    await refused(api.answerMatter(`${matter.id}-other`, given as never), 404, 'Nothing waits for this answer any more.');
    await finish('first');
    await ends();
  });

  describe('the stream', () => {
    type Numbered = Exclude<ChatPageWord, { type: 'hello' | 'ping' }>;
    const kindOf = (word: Numbered) => word.type === 'list' || word.type === 'matters' ? word.type : 'chat';
    const toOf = (word: Numbered): number => {
      if (word.type === 'list' || word.type === 'matters') return word.data.version;
      return word.type === 'chat' ? word.data.event.seq : word.data.seq;
    };
    const closers: Array<() => void> = [];
    afterEach(() => { for (const close of closers.splice(0)) close(); });

    async function listen(from: Positions & { chat?: number }) {
      const heard: Numbered[] = [];
      let hello: Extract<ChatPageWord, { type: 'hello' }>['data'] | undefined;
      let lost = false;
      closers.push(api.stream(() => ({ list: from.list, matters: from.matters, chat, from: from.chat }), {
        onWord: word => {
          if (word.type === 'hello') hello = word.data;
          else if (word.type !== 'ping') heard.push(word);
        },
        onLost: () => { lost = true; },
      }));
      await waitUntil(() => hello !== undefined, { waitingFor: 'the hello' });
      return {
        hello: hello!, heard, isLost: () => lost,
        upTo: (kind: 'list' | 'matters' | 'chat', position: number) => waitUntil(
          () => heard.some(word => kindOf(word) === kind && toOf(word) >= position), { waitingFor: `${kind} ${position}` }),
      };
    }

    function expectNoGaps(heard: Numbered[], from: Positions) {
      for (const kind of ['list', 'matters', 'chat'] as const) {
        let position = from[kind]!;
        for (const word of heard.filter(one => kindOf(one) === kind)) {
          expect(word.data.from).toBeLessThanOrEqual(position);
          expect(toOf(word)).toBeGreaterThan(position);
          position = toOf(word);
        }
      }
    }

    it('says everything that happens, from where the page is and without a gap', async () => {
      await begin();
      const { at } = await open();
      const { hello, heard, upTo } = await listen(at);
      expect(hello).toMatchObject({ life: expect.any(String), pingEvery: expect.any(Number), from: at });
      await upTo('chat', (await send('second')).at.chat!);
      await finish('first');
      await isSaid('first', 'second');
      await finish('second');
      await ends();
      await upTo('list', (await api.renameChat(chat, 'A new name')).at.list!);
      await api.changeSetup(chat, { ...server.setup, level: 'matters' });
      const now = (await open()).at;
      await upTo('chat', now.chat!);
      expectNoGaps(heard, at);
      const outboxes = heard.flatMap(word => word.type === 'outbox' ? [word.data.entries.map(({ clientId }) => clientId).join()] : []);
      expect(outboxes.filter((entries, index) => entries !== outboxes[index - 1])).toEqual(['second', '']);
      const messages = heard.flatMap(word => word.type === 'chat' && word.data.event.type === 'message' && word.data.event.message.role === 'user'
        ? [word.data.event.message.id] : []);
      expect(messages).toEqual(['second']);
      expect(heard.flatMap(word => word.type === 'setup' ? [word.data.setup.level] : [])).toEqual(['matters']);
      const titles = heard.flatMap(word => word.type === 'list' ? word.data.rows.map(({ id, title }) => `${id} ${title}`) : []);
      expect(titles).toContain(`${chat} A new name`);
    });

    it('goes on where it broke', async () => {
      await begin();
      const { at } = await open();
      const first = await listen(at);
      server.breakStreams();
      await waitUntil(first.isLost, { waitingFor: 'the end of the stream' });
      await send('second');
      const { at: now } = await open();
      const { hello, heard, upTo } = await listen(at);
      expect(hello.life).toBe(first.hello.life);
      expect(hello.from.chat).toBe(at.chat);
      await upTo('chat', now.chat!);
      expectNoGaps(heard, at);
      await finish('first');
      await isSaid('first', 'second');
      await finish('second');
      await ends();
    });

    it('says that the server began anew', async () => {
      await begin();
      await finish('first');
      await ends();
      const before = await listen((await open()).at);
      await server.restart();
      await waitUntil(before.isLost, { waitingFor: 'the end of the stream' });
      const { at } = await open();
      const { hello } = await listen(at);
      expect(hello.life).not.toBe(before.hello.life);
      expect(hello.from).toEqual(at);
    });
  });
});
