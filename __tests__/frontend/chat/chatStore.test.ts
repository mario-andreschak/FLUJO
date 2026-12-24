import {
  chatStateOf,
  isUnread,
  type ChatDraft,
  type ConversationListItem,
  type Matter,
} from '@/shared/types/chatPage';
import {
  createChatStore,
  selectChatMessage,
  selectChatPicture,
  type DraftDatabase,
} from '@/frontend/chat/store';
import {
  StandInChatServer,
  StandInDraftChannelHub,
  StandInDraftDatabase,
} from './standInServer';

const row = (patch: Partial<ConversationListItem> = {}): ConversationListItem => ({
  id: 'chat-1',
  title: 'A chat',
  flowId: null,
  createdAt: 1,
  updatedAt: 1,
  status: 'completed',
  ...patch,
});

describe('chat page shared state', () => {
  it('derives the five states and unread mark from the shared row contract', () => {
    expect(chatStateOf(row({ waitingFor: 'question' }))).toBe('needs-you');
    expect(chatStateOf(row({ waitingFor: 'decision', status: 'error' }))).toBe('failed');
    expect(chatStateOf(row({ status: 'running' }))).toBe('working');
    expect(chatStateOf(row({ resumesAt: 10 }))).toBe('paused');
    expect(chatStateOf(row({ status: 'error' }))).toBe('failed');
    expect(chatStateOf(row())).toBe('done');
    expect(isUnread(row({ finishedAt: 20, seenAt: 19 }))).toBe(true);
    expect(isUnread(row({ waitingSince: 20, seenAt: 20 }))).toBe(false);
  });
});

describe('chat page store', () => {
  it('shows sends, renames, deletions, and answers immediately, then takes them back when refused', async () => {
    const server = new StandInChatServer();
    server.seedChat({ id: 'chat-1', title: 'Before' });
    const matter: Matter = {
      id: 'matter-1',
      kind: 'question',
      source: 'chat',
      chat: 'chat-1',
      title: 'Choose',
      text: 'Round or square?',
      actions: [],
      askedAt: 2,
    };
    server.seedMatter(matter);
    const store = createChatStore({
      api: server.api(),
      id: () => 'message-1',
      now: () => server.now(),
    });
    await store.start();
    await store.openChat('chat-1');

    server.rejectNext('send', 'This chat was deleted.', 409);
    const sending = store.sendMessage('chat-1', {
      clientId: 'message-1',
      text: 'Keep this text',
      when: 'now',
    });
    expect(selectChatMessage(store.get(), 'chat-1', 'message-1')?.content).toBe('Keep this text');
    await expect(sending).resolves.toBe(false);
    expect(selectChatMessage(store.get(), 'chat-1', 'message-1')).toBeUndefined();
    expect(store.get().drafts.get('chat-1')?.text).toBe('Keep this text');
    expect(store.get().problems.get('chat-1')?.key).toBe('chat.page.changeNotSaved');

    server.rejectNext('rename');
    const renaming = store.renameChat('chat-1', 'After');
    expect(store.get().rows.get('chat-1')?.title).toBe('After');
    await expect(renaming).resolves.toBe(false);
    expect(store.get().rows.get('chat-1')?.title).toBe('Before');

    server.rejectNext('delete');
    const deleting = store.deleteChat('chat-1');
    expect(store.get().rows.has('chat-1')).toBe(false);
    await expect(deleting).resolves.toBe(false);
    expect(store.get().rows.has('chat-1')).toBe(true);

    server.rejectNext('answer');
    const answering = store.answerMatter('matter-1', { action: 'answer', value: 'Round' });
    expect(store.get().matters.has('matter-1')).toBe(false);
    await expect(answering).resolves.toBe(false);
    expect(store.get().matters.has('matter-1')).toBe(true);
    store.destroy();
  });

  it('keeps an own change visible while an older server event is still arriving', async () => {
    const server = new StandInChatServer();
    server.seedChat({ id: 'chat-1', title: 'Before' });
    server.seedMatter({
      id: 'matter-1',
      kind: 'question',
      source: 'chat',
      chat: 'chat-1',
      title: 'Choose',
      text: 'Round or square?',
      actions: [],
      askedAt: 2,
    });
    const store = createChatStore({ api: server.api() });
    await store.start();

    server.holdStream();
    server.changeRows([{ ...server.rows()[0], title: 'Before', activity: 'Older event' }]);
    server.holdAnswers();
    const renaming = store.renameChat('chat-1', 'After');
    server.flushStream({ drop: new Set([1]) });
    await Promise.resolve();

    expect(store.get().rows.get('chat-1')?.title).toBe('After');
    server.releaseAnswers();
    await renaming;
    expect(store.get().rows.get('chat-1')?.title).toBe('After');

    server.holdStream();
    server.repeatMatter('matter-1');
    server.holdAnswers();
    const answering = store.answerMatter('matter-1', { action: 'answer', value: 'Round' });
    server.flushStream({ drop: new Set([1]) });
    await Promise.resolve();

    expect(store.get().matters.has('matter-1')).toBe(false);
    server.releaseAnswers();
    await answering;
    store.destroy();
  });

  it('uses one client id for every retry and never creates a second message', async () => {
    const server = new StandInChatServer();
    server.seedChat({ id: 'chat-1' });
    const store = createChatStore({ api: server.api(), now: () => server.now() });
    await store.start();
    await store.openChat('chat-1');
    server.holdAnswers();

    const first = store.sendMessage('chat-1', {
      clientId: 'same-message',
      text: 'Once',
      when: 'now',
    });
    const second = store.sendMessage('chat-1', {
      clientId: 'same-message',
      text: 'Once',
      when: 'now',
    });
    expect(server.calls.send).toBe(1);
    server.releaseAnswers('reverse');
    await Promise.all([first, second]);

    expect(server.picture('chat-1').messages.filter(message => message.id === 'same-message')).toHaveLength(1);
    expect(selectChatPicture(store.get(), 'chat-1')?.messages.filter(message => message.id === 'same-message')).toHaveLength(1);

    server.holdStream();
    server.loseNextAnswer('send');
    await expect(store.sendMessage('chat-1', {
      clientId: 'lost-answer',
      text: 'Still once',
      when: 'now',
    })).resolves.toBe(false);
    server.restart();
    await store.resume();

    expect(server.calls.send).toBe(3);
    expect(server.picture('chat-1').messages.filter(message => message.id === 'lost-answer')).toHaveLength(1);
    expect(selectChatPicture(store.get(), 'chat-1')?.messages.filter(message => message.id === 'lost-answer')).toHaveLength(1);
    store.destroy();
  });

  it('keeps the last ten opened chats so switching paints the kept picture in the same frame', async () => {
    const server = new StandInChatServer();
    for (let index = 0; index < 12; index++) {
      server.seedChat({
        id: `chat-${index}`,
        messages: [{
          id: `message-${index}`,
          role: 'assistant',
          content: `Picture ${index}`,
          timestamp: index,
        }],
      });
    }
    const store = createChatStore({ api: server.api(), chatCacheSize: 10 });
    await store.start();
    for (let index = 0; index < 10; index++) await store.openChat(`chat-${index}`);

    const openCalls = server.calls.open;
    const opening = store.openChat('chat-8');
    expect(store.get().openedChatId).toBe('chat-8');
    expect(selectChatMessage(store.get(), 'chat-8', 'message-8')?.content).toBe('Picture 8');
    await opening;
    expect(server.calls.open).toBe(openCalls);
    store.destroy();
  });

  it('keeps drafts with files across reloads and page crashes, and shares the newest untouched draft between windows', async () => {
    const server = new StandInChatServer();
    server.seedChat({ id: 'chat-1' });
    const database = new StandInDraftDatabase();
    const channels = new StandInDraftChannelHub();
    let now = 1;
    const first = createChatStore({
      api: server.api(),
      drafts: database,
      draftChannel: channels.channel(),
      writerId: 'window-a',
      now: () => now,
    });
    await first.start();
    first.setDraft('chat-1', {
      text: 'Draft A',
      files: [{
        id: 'file-1',
        name: 'notes.txt',
        size: 3,
        type: 'text/plain',
        bytes: new Uint8Array([1, 2, 3]),
      }],
    });
    await first.flushDrafts();

    const reloaded = createChatStore({
      api: server.api(),
      drafts: database,
      draftChannel: channels.channel(),
      writerId: 'window-b',
      now: () => now,
    });
    await reloaded.start();
    expect(reloaded.get().drafts.get('chat-1')?.text).toBe('Draft A');
    expect(reloaded.get().drafts.get('chat-1')?.files[0].name).toBe('notes.txt');

    now++;
    first.setDraft('chat-1', { text: 'Newest untouched' });
    await first.flushDrafts();
    expect(reloaded.get().drafts.get('chat-1')?.text).toBe('Newest untouched');

    reloaded.setDraft('chat-1', { text: 'Editing here' });
    now++;
    first.setDraft('chat-1', { text: 'Remote while touched' });
    await first.flushDrafts();
    expect(reloaded.get().drafts.get('chat-1')?.text).toBe('Editing here');

    reloaded.markDraftUntouched('chat-1');
    now++;
    first.setDraft('chat-1', { text: 'Remote after untouched' });
    await first.flushDrafts();
    expect(reloaded.get().drafts.get('chat-1')?.text).toBe('Remote after untouched');

    first.destroy();
    reloaded.destroy();
  });

  it('opens the page while a busy draft database finishes in the background', async () => {
    const server = new StandInChatServer();
    let finishRead: (drafts: ChatDraft[]) => void = () => undefined;
    const waiting = new Promise<ChatDraft[]>(resolve => { finishRead = resolve; });
    const database: DraftDatabase = {
      readAll: () => waiting,
      put: async () => undefined,
      delete: async () => undefined,
    };
    const store = createChatStore({ api: server.api(), drafts: database });
    let started = false;
    const starting = store.start().then(() => { started = true; });
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    const openedBeforeDrafts = started;

    finishRead([]);
    await starting;
    store.destroy();
    expect(openedBeforeDrafts).toBe(true);
  });

  it.each([
    ['full', new Error('The database is full.')],
    ['missing', new Error('IndexedDB is not available.')],
  ])('keeps draft text in memory and exposes a catalog message when IndexedDB is %s', async (_name, failure) => {
    const server = new StandInChatServer();
    const database = new StandInDraftDatabase();
    database.failWrites = failure;
    const store = createChatStore({ api: server.api(), drafts: database });
    await store.start();
    store.setDraft('new', { text: 'Text that must stay' });
    await store.flushDrafts();

    expect(store.get().drafts.get('new')?.text).toBe('Text that must stay');
    expect(store.get().draftProblems.get('new')?.key).toBe('chat.draft.notSaved');
    store.destroy();
  });

  it('applies reordered list versions in server order and reloads a list gap', async () => {
    const server = new StandInChatServer();
    server.seedChat({ id: 'chat-1' });
    server.seedChat({ id: 'chat-2' });
    const store = createChatStore({ api: server.api() });
    await store.start();

    server.holdStream();
    server.changeRows([{ ...server.rows().find(item => item.id === 'chat-1')!, activity: 'Older' }]);
    server.changeRows([{ ...server.rows().find(item => item.id === 'chat-1')!, activity: 'Newest' }]);
    server.flushStream({ order: 'reverse' });
    await store.waitForIdle();
    expect(store.get().rows.get('chat-1')?.activity).toBe('Newest');

    const listCalls = server.calls.list;
    server.holdStream();
    server.changeRows([{ ...server.rows().find(item => item.id === 'chat-1')!, ai: 'Changed while asleep' }]);
    server.changeRows([{ ...server.rows().find(item => item.id === 'chat-2')!, activity: 'Visible event' }]);
    server.flushStream({ drop: new Set([0]) });
    await store.waitForIdle();

    expect(server.calls.list).toBeGreaterThan(listCalls);
    expect(store.get().rows.get('chat-1')?.ai).toBe('Changed while asleep');
    expect(store.get().rows.get('chat-2')?.activity).toBe('Visible event');
    store.destroy();
  });

  it('keeps live tool calls in the run steps until they finish', async () => {
    const server = new StandInChatServer();
    server.seedChat({ id: 'chat-1' });
    const store = createChatStore({ api: server.api() });
    await store.start();
    await store.openChat('chat-1');

    server.startRun('chat-1');
    server.startTool('chat-1', 'tool-1', 'filesystem.read', JSON.stringify({ path: 'src/app/page.tsx' }));
    expect(store.get().chats.get('chat-1')?.run?.steps).toEqual([
      expect.objectContaining({
        id: 'tool-1',
        kind: 'read',
        text: 'chat.step.read',
        values: expect.objectContaining({ target: 'src/app/page.tsx' }),
        state: 'working',
      }),
    ]);

    server.finishTool('chat-1', 'tool-1', 'filesystem.read');
    expect(store.get().chats.get('chat-1')?.run?.steps[0]).toEqual(expect.objectContaining({
      state: 'done',
      endedAt: server.now(),
    }));
    store.destroy();
  });

  it('updates 10,000 list rows at 50 changes a second without comparing or repainting the whole list', async () => {
    const server = new StandInChatServer();
    server.seedRows(10_000);
    const store = createChatStore({ api: server.api(), listPageSize: 10_000 });
    await store.start();

    let unchangedRenders = 0;
    const unsubscribe = store.subscribeSelector(
      state => state.rows.get('chat-09999'),
      () => { unchangedRenders++; },
    );
    const before = store.get().metrics;
    const changed = server.rows().slice(0, 50).map((item, index) => ({
      ...item,
      activity: `Change ${index}`,
    }));
    server.holdStream();
    server.changeRows(changed);
    server.flushStream();
    await store.waitForIdle();
    const after = store.get().metrics;

    expect(after.listComparisons - before.listComparisons).toBeLessThan(1_000);
    expect(after.listPublishes - before.listPublishes).toBeLessThanOrEqual(2);
    expect(unchangedRenders).toBe(0);
    unsubscribe();
    store.destroy();
  });

  it('catches up after a phone sleeps for an hour without changing the reading place', async () => {
    const server = new StandInChatServer();
    server.seedChat({ id: 'chat-1' });
    const store = createChatStore({ api: server.api() });
    await store.start();
    await store.openChat('chat-1');
    store.setReadingPlace('chat-1', { messageId: 'anchor', offset: 23 });
    const reading = store.get().chats.get('chat-1')?.reading;

    server.breakStreams();
    server.advance(60 * 60 * 1_000);
    for (const word of ['An ', 'hour ', 'later.']) server.appendAssistantWord('chat-1', 'answer-1', word);
    await store.resume();
    await store.waitForIdle();

    expect(selectChatMessage(store.get(), 'chat-1', 'answer-1')?.content).toBe('An hour later.');
    expect(store.get().chats.get('chat-1')?.reading).toBe(reading);
    store.destroy();
  });
});
