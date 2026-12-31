/**
 * @jest-environment node
 */
import { promises as fs } from 'node:fs';
import {
  chatState, inDb, newChatFolder, putChatFile, removeChatFolder, saveChat, startServer, type ChatServer,
} from '../helpers/chatServer';
import { waitUntil } from '../helpers/waitFor';

const mockWarnings: unknown[][] = [];
jest.mock('@/utils/logger', () => ({
  createLogger: () => ({
    debug: () => {}, verbose: () => {}, info: () => {}, error: () => {}, warn: (...args: unknown[]) => { mockWarnings.push(args); },
  }),
}));

let server: ChatServer;
const titles = async () => {
  const view = await server.index.openConversationIndex();
  return Object.fromEntries([...view.ids()].sort().map(id => [id, view.get(id)!.title]));
};

beforeEach(async () => {
  mockWarnings.length = 0;
  await newChatFolder();
  server = startServer();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await removeChatFolder();
});

/** Holds the reading of one chat file until the test lets it go. */
function holdReading(id: string) {
  const open = fs.open.bind(fs);
  let letGo = () => {};
  const held = new Promise<void>(resolve => { letGo = resolve; });
  let reached = () => {};
  const reading = new Promise<void>(resolve => { reached = resolve; });
  jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    const handle = await open(...args);
    if (String(args[0]).endsWith(`${id}.json`) && String(args[0]).includes('conversations')) {
      const read = handle.readFile.bind(handle);
      handle.readFile = (async (...options: Parameters<typeof handle.readFile>) => {
        const text = await read(...options);
        reached();
        await held;
        return text;
      }) as typeof handle.readFile;
    }
    return handle;
  });
  return { reading, letGo };
}

describe('the first start after an update', () => {
  const oldSummary = (id: string) => ({
    version: 10, id, title: `Old ${id}`, flowId: null, createdAt: 1, updatedAt: 2, snapshotMtimeMs: 1, snapshotSize: 1,
  });

  it('answers from the older summaries at once and reads the chats behind it, the newest first', async () => {
    await fs.mkdir(inDb('conversation-summaries'), { recursive: true });
    for (const [at, id] of ['first', 'second', 'third'].entries()) {
      await putChatFile(id, { title: `New ${id}` });
      await fs.utimes(inDb('conversations', `${id}.json`), 1_000 + at, 1_000 + at);
      await fs.writeFile(inDb('conversation-summaries', `${id}.json`), JSON.stringify(oldSummary(id)));
    }
    const { reading, letGo } = holdReading('third');
    expect(await titles()).toEqual({ first: 'Old first', second: 'Old second', third: 'Old third' });
    await reading;
    expect(await titles()).toEqual({ first: 'Old first', second: 'Old second', third: 'Old third' });
    letGo();
    await waitUntil(async () => (await titles()).first === 'New first');
    expect(await titles()).toEqual({ first: 'New first', second: 'New second', third: 'New third' });
  });

  it('shows the newest chats of a list that was never made, says that more are read, and brings them', async () => {
    for (const [at, id] of ['oldest', 'older', 'newest'].entries()) {
      await putChatFile(id);
      await fs.utimes(inDb('conversations', `${id}.json`), 1_000 + at, 1_000 + at);
    }
    const { letGo } = holdReading('older');
    const view = await server.index.openConversationIndex();
    expect([[...view.ids()], view.isReading]).toEqual([['newest'], true]);
    const told: string[] = [];
    server.index.watchConversationIndex(id => told.push(`${id}${view.isReading ? '' : ', the last one'}`));

    const whole = server.index.openWholeConversationIndex().then(all => [...all.ids()].sort());
    letGo();
    expect(await whole).toEqual(['newest', 'older', 'oldest']);
    expect(told).toEqual(['older', 'oldest, the last one']);
  });

  it('does not go on saying that chats are read when one cannot be read', async () => {
    await putChatFile('fine');
    await fs.writeFile(inDb('conversations', 'broken.json'), '{');
    const view = await server.index.openWholeConversationIndex();
    expect([[...view.ids()], view.isReading]).toEqual([['fine'], false]);

    await server.indexes.saveIndexesNow();
    server = startServer();
    const open = jest.spyOn(fs, 'open');
    expect((await server.index.openConversationIndex()).isReading).toBe(false);
    await server.index.listConversationSummaries();
    expect(open.mock.calls.filter(([file]) => String(file).endsWith('broken.json'))).toEqual([]);
    await putChatFile('broken');
    expect((await server.index.listConversationSummaries()).map(({ id }) => id).sort()).toEqual(['broken', 'fine']);
  });

  it('does not begin to ask about errors that were there before it, and asks about the next one', async () => {
    const failed = { title: 'New old', source: 'chat', status: 'error', lastError: { message: 'No money.', occurredAt: 2 } } as const;
    await fs.mkdir(inDb('conversation-summaries'), { recursive: true });
    await putChatFile('old', failed);
    await fs.writeFile(inDb('conversation-summaries', 'old.json'), JSON.stringify({ ...oldSummary('old'), status: 'error', lastError: { message: 'No money.' } }));
    const { chatsThatAsk } = jest.requireActual<typeof import('@/backend/services/pendingInputs/openMatters')>('@/backend/services/pendingInputs/openMatters');
    await titles();
    await waitUntil(async () => (await titles()).old === 'New old');
    expect(await chatsThatAsk()).toEqual(new Set());
    await saveChat(server, 'old', { ...failed, title: 'Another name' });
    expect(await chatsThatAsk()).toEqual(new Set());

    server.bus.emit('old', { type: 'run:start', flowId: 'agent' });
    await saveChat(server, 'old', { ...failed, lastError: { message: 'No money.', occurredAt: 3 } });
    expect(await chatsThatAsk()).toEqual(new Set(['old']));
  });

  it('asks whether a call happened that FLUJO was closed in', async () => {
    const { chatsThatAsk } = jest.requireActual<typeof import('@/backend/services/pendingInputs/openMatters')>('@/backend/services/pendingInputs/openMatters');
    await saveChat(server, 'cut', { source: 'chat', status: 'running' });
    expect(await chatsThatAsk()).toEqual(new Set());
    await saveChat(server, 'cut', {
      source: 'chat', status: 'awaiting_tool_approval',
      pendingInputs: [{
        kind: 'approval', id: 'call', toolCallId: 'call', text: 'send_it', askedAt: 5, askedBy: { kind: 'model' }, cutOff: { startedAt: 4 },
        toolCall: { id: 'call', type: 'function', function: { name: 'send_it', arguments: '{}' } },
      }],
    });
    expect(await chatsThatAsk()).toEqual(new Set(['cut']));
  });

  it('never makes the saving of a chat wait for the list', async () => {
    await putChatFile('big');
    const { reading, letGo } = holdReading('big');
    const opening = server.index.openConversationIndex();
    await reading;
    await saveChat(server, 'mine', { title: 'Saved meanwhile' });
    letGo();
    await opening;
    expect((await titles()).mine).toBe('Saved meanwhile');
  });

  it('reads one large history after the other and says what it costs', async () => {
    for (const id of ['a', 'b', 'c']) await putChatFile(id);
    const { getConversationLogReadAdmission } =
      jest.requireActual<typeof import('@/backend/execution/flow/conversationLogReadAdmission')>('@/backend/execution/flow/conversationLogReadAdmission');
    const { reading, letGo } = holdReading('b');
    const opening = server.index.openConversationIndex();
    await reading;
    expect(getConversationLogReadAdmission()).toMatchObject({ active: 1 });
    letGo();
    await opening;
    expect(Object.keys(await titles())).toEqual(['a', 'b', 'c']);
  });
});

describe('what is on disk', () => {
  it('is known after a restart without reading a chat', async () => {
    for (let at = 0; at < 30; at += 1) await putChatFile(`chat-${at}`);
    await server.index.listConversationSummaries();
    await server.indexes.saveIndexesNow();

    server = startServer();
    const open = jest.spyOn(fs, 'open');
    expect(Object.keys(await titles())).toHaveLength(30);
    await server.index.listConversationSummaries();
    expect(open.mock.calls.filter(([file]) => String(file).includes('conversations'))).toEqual([]);
  });

  it('is found again after a crash, and after files changed without FLUJO', async () => {
    await saveChat(server, 'kept');
    await saveChat(server, 'gone');
    await server.indexes.saveIndexesNow();
    await putChatFile('kept', { title: 'Saved right before the crash' });
    await fs.unlink(inDb('conversations', 'gone.json'));

    server = startServer();
    await titles();
    await waitUntil(async () => (await titles()).kept === 'Saved right before the crash');
    expect(await titles()).toEqual({ kept: 'Saved right before the crash' });

    await putChatFile('copied-back');
    await waitUntil(async () => 'copied-back' in await titles());
  });

  it('says after a crash when the newest work ended, and a message that is taken out is no news', async () => {
    const finishedAt = async () => (await server.index.openConversationIndex()).get('chat')!.finishedAt;
    await saveChat(server, 'chat', { lastUserMessageAt: 4_000, updatedAt: 5_000 });
    await server.indexes.saveIndexesNow();
    await putChatFile('chat', { lastUserMessageAt: 11_000, updatedAt: 12_000 });

    server = startServer();
    await server.index.listConversationSummaries();
    expect(await finishedAt()).toBe(12_000);
    await saveChat(server, 'chat', { lastUserMessageAt: 4_000, updatedAt: 13_000 });
    expect(await finishedAt()).toBe(12_000);
  });

  it.each(['{broken', '{"chats":[]}', '[{"version":11}\n,["kept",{"id":"kept"},null]\n]'])(
    'is read again when the saved list is damaged: %s', async text => {
      await saveChat(server, 'kept');
      await fs.writeFile(inDb('conversation-index.json'), text);
      server = startServer();
      await titles();
      await waitUntil(async () => (await titles()).kept === 'Chat kept');
    });

  it('is shown although reading failed for a moment, and also when the first try failed for good', async () => {
    await saveChat(server, 'kept');
    await server.indexes.saveIndexesNow();
    server = startServer();
    const readdir = fs.readdir.bind(fs);
    let failures = 8;
    jest.spyOn(fs, 'readdir').mockImplementation((async (...args: Parameters<typeof fs.readdir>) => {
      if (failures-- > 0) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return readdir(...args);
    }) as typeof fs.readdir);
    await fs.rm(inDb('conversation-index.json'));
    await titles();
    await waitUntil(async () => (await titles()).kept === 'Chat kept');
  });

  it('leaves out what is not a readable chat and keeps the others', async () => {
    await putChatFile('fine');
    await fs.writeFile(inDb('conversations', 'broken.json'), '{');
    await fs.mkdir(inDb('conversations', 'folder.json'));
    expect(await titles()).toEqual({ fine: 'Chat fine' });
  });
});

describe('when something changes while the files are read', () => {
  it('keeps the newer chat', async () => {
    await saveChat(server, 'chat', { title: 'one' });
    await putChatFile('chat', { title: 'two, longer' });
    const { reading, letGo } = holdReading('chat');
    const comparing = server.index.listConversationSummaries();
    await reading;
    await saveChat(server, 'chat', { title: 'three, the newest', updatedAt: 3_000 });
    letGo();
    await comparing;
    expect(await titles()).toEqual({ chat: 'three, the newest' });
    expect(JSON.parse(await fs.readFile(inDb('conversation-summaries', 'chat.json'), 'utf8')).title).toBe('three, the newest');
  });

  it('does not bring a deleted chat back', async () => {
    await saveChat(server, 'chat', { title: 'one' });
    await putChatFile('chat', { title: 'two, longer' });
    const { reading, letGo } = holdReading('chat');
    const comparing = server.index.listConversationSummaries();
    await reading;
    const deleting = server.deletion.deleteConversations(['chat'], 'never', 'helpers-too');
    letGo();
    await Promise.all([comparing, deleting]);
    expect(await titles()).toEqual({});
  });

  it('keeps a chat that was made after the folder was read', async () => {
    await saveChat(server, 'old');
    const readdir = fs.readdir.bind(fs);
    jest.spyOn(fs, 'readdir').mockImplementationOnce((async (...args: Parameters<typeof fs.readdir>) => {
      const names = await readdir(...args);
      await saveChat(server, 'new');
      return names;
    }) as typeof fs.readdir);
    await server.index.listConversationSummaries();
    expect(Object.keys(await titles())).toEqual(['new', 'old']);
  });
});

describe('what a chat says', () => {
  it('goes away again when the chat does not say it any more', async () => {
    const full = {
      status: 'error' as const,
      lastError: { message: 'It broke', code: 'x', errorClass: 'unknown' as never },
      lastUserMessageAt: 5, plannedExecutionId: 'plan', parentConversationId: 'parent', rootConversationId: 'root',
      source: 'schedule' as const, personaTargetId: 'persona', personaBehaviorSlotKey: 'primary', personaArchived: true as const,
      subflowLane: { sessionKey: 'key', sessionIdentity: 'identity' } as never,
      recovery: { classification: 'permanent_failure' } as never,
      flowSnapshot: { id: 'agent', name: 'Writer' } as never,
      messages: [{ role: 'assistant', content: 'hi', fleetRun: { machineName: 'attic' } }] as never,
    };
    await saveChat(server, 'chat', full);
    const view = await server.index.openConversationIndex();
    expect(view.get('chat')).toMatchObject({ machine: 'attic', personaId: 'persona', lastError: { message: 'It broke' } });

    await saveChat(server, 'chat', { status: 'running', updatedAt: 3_000 });
    expect(view.get('chat')).toEqual({
      id: 'chat', title: 'Chat chat', flowId: 'agent', status: 'running', createdAt: 1_000, updatedAt: 3_000,
    });
  });

  it('names its agent, but never the inner workflow of an agent with memory', async () => {
    const flowSnapshot = { id: 'agent', name: 'Writer' } as never;
    await saveChat(server, 'with-agent', { flowSnapshot });
    await saveChat(server, 'with-memory', { flowSnapshot, personaTargetId: 'persona' });
    const view = await server.index.openConversationIndex();
    expect([view.get('with-agent')?.agentName, view.get('with-memory')?.agentName]).toEqual(['Writer', undefined]);
  });

  it('keeps the AI that answered last and the time it was finished, also over a new title', async () => {
    await saveChat(server, 'chat', { status: 'running' });
    server.bus.emit('chat', { type: 'run:start', flowId: 'agent' });
    server.bus.emit('chat', { type: 'model:start', model: 'some-ai' });
    await saveChat(server, 'chat', { updatedAt: 5_000 });
    await saveChat(server, 'chat', { title: 'Renamed', updatedAt: 9_000 });
    const view = await server.index.openConversationIndex();
    expect(view.get('chat')).toMatchObject({ title: 'Renamed', ai: 'some-ai', finishedAt: 5_000 });

    server.bus.emit('chat', { type: 'run:start', flowId: 'agent' });
    await saveChat(server, 'chat', { updatedAt: 12_000 });
    expect(view.get('chat')!.finishedAt).toBe(12_000);
  });

  it('is not finished when the person stopped it', async () => {
    await saveChat(server, 'chat', { status: 'error', recovery: { classification: 'cancelled' } as never });
    expect((await server.index.openConversationIndex()).get('chat')!.finishedAt).toBeUndefined();
  });

  it('knows folder and branch, also after the folder was changed and after a restart', async () => {
    const { bindChatProject, addProject } =
      jest.requireActual<typeof import('@/backend/services/projects/projectStore')>('@/backend/services/projects/projectStore');
    const { rememberBranches } =
      jest.requireActual<typeof import('@/backend/services/projects/projectBranches')>('@/backend/services/projects/projectBranches');
    await fs.mkdir(inDb('..', 'garden'), { recursive: true });
    const project = await addProject(inDb('..', 'garden'));
    await saveChat(server, 'chat');
    const view = await server.index.openConversationIndex();
    expect(view.get('chat')!.folder).toBeUndefined();

    await bindChatProject('chat', project);
    await waitUntil(() => view.get('chat')!.folder !== undefined);
    expect(view.get('chat')!.folder).toEqual({ path: project, name: 'garden' });

    rememberBranches([{ path: project, branch: 'spring' }]);
    await saveChat(server, 'chat', { updatedAt: 3_000 });
    await server.indexes.saveIndexesNow();
    server = startServer();
    await saveChat(server, 'chat', { updatedAt: 4_000 });
    expect((await server.index.openConversationIndex()).get('chat')!.folder).toEqual({ path: project, name: 'garden', branch: 'spring' });
  });
});

describe('the numbers of the changes', () => {
  it('are not given twice after a crash, and the server says that it is another one', async () => {
    await saveChat(server, 'chat');
    await server.indexes.saveIndexesNow();
    const life = server.index.serverLife;
    for (let at = 0; at < 50; at += 1) server.index.touchConversationsInIndex(['chat']);
    const last = server.index.touchConversationsInIndex([]);

    await waitUntil(() => Date.now() > last);
    server = startServer();
    expect(server.index.touchConversationsInIndex([])).toBeGreaterThan(last);
    expect(server.index.serverLife).not.toBe(life);
    expect(server.index.conversationsChangedSince(last)).toBeUndefined();
  });

  it('name each changed chat once', async () => {
    for (const id of ['a', 'b']) await saveChat(server, id);
    const from = server.index.touchConversationsInIndex([]);
    server.index.touchConversationsInIndex(['a', 'a', 'a']);
    expect(server.index.conversationsChangedSince(from)).toEqual(['a']);
    expect(server.index.conversationsChangedSince(from + 4)).toBeUndefined();
  });

  it('go on for what a chat does right now without writing the list again', async () => {
    await saveChat(server, 'chat', { status: 'running' });
    await server.indexes.saveIndexesNow();
    await fs.writeFile(inDb('conversation-index.json'), 'untouched');
    const from = server.index.touchConversationsInIndex([]);
    server.bus.emit('chat', { type: 'tool:call', toolCallId: 't', name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) } as never);
    expect(server.index.conversationsChangedSince(from)).toEqual(['chat']);
    expect(server.index.conversationActivity('chat')).toMatchObject({ key: 'chat.step.read', values: { target: 'a.ts' } });
    server.bus.emit('chat', { type: 'run:done', status: 'completed' });
    expect(server.index.conversationActivity('chat')).toBeUndefined();
    await server.indexes.saveIndexesNow();
    expect(await fs.readFile(inDb('conversation-index.json'), 'utf8')).toBe('untouched');
  });
});

it('writes nothing into a workspace that was removed', async () => {
  await saveChat(server, 'chat');
  await fs.rm(inDb(), { recursive: true, maxRetries: 10, retryDelay: 100 });
  await server.indexes.saveIndexesNow();
  await expect(fs.stat(inDb())).rejects.toMatchObject({ code: 'ENOENT' });
});

it('takes the id from the name of the file', async () => {
  await putChatFile('copy', { conversationId: 'original' });
  expect(await titles()).toEqual({ copy: 'Chat copy' });
  expect(chatState('copy').conversationId).toBe('copy');
});
