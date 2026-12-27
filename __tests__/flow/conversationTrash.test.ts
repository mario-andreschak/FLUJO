/**
 * @jest-environment node
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SharedState } from '@/backend/execution/flow/types';
import { chatState, exists, inDb, newChatFolder, putChatFile, removeChatFolder, saveChat, startServer, type ChatServer } from '../helpers/chatServer';
import { waitUntil } from '../helpers/waitFor';

/** No agent works here and no app is used: with them every start of the server would load the whole engine. */
jest.mock('@/backend/execution/flow/chatDelivery', () => ({ stopStart: async () => undefined }));
jest.mock('@/backend/services/enduringAgents', () => ({ listPersonaFlowDispatches: async () => [] }));
jest.mock('@/backend/services/mcp', () => ({}));

jest.setTimeout(60_000);

let server: ChatServer;
const all = () => true;
const aMomentLater = () => { const now = Date.now(); return waitUntil(() => Date.now() > now); };
const remove = async (...ids: string[]) => {
  const result = await server.deletion.deleteConversations(ids, 'with-owner-rules', 'helpers-too');
  await server.trash.deletedChatsMoved();
  return result;
};
const restore = (...ids: string[]) => server.trash.restoreConversations(ids, all);
const versionOf = (first: string) => ({ versionOf: { first, chat: first, replaces: 'm', message: 'n' } });
const live = async () => [...(await server.index.openConversationIndex()).ids()].sort();
const deleted = async () => [...(await server.trash.deletedConversations()).keys()].sort();

const PART_FILES = (id: string) => [
  ['conversations', `${id}.json`], ['conversation-summaries', `${id}.json`], ['conversation-messages', id, '0-first.json'],
  ['conversation-logs', `${id}.jsonl`],
  ['chat-projects', `${id}.json`], ['a2a_chats', `${id}.json`], ['model-turns', id, 'turn.json'], ['run-resources', id, 'picture.png'],
];
const PARTS = (id: string) => PART_FILES(id).map(parts => inDb(...parts));

async function wholeChat(id: string, state: Partial<SharedState> = {}): Promise<void> {
  await saveChat(server, id, state);
  for (const file of PARTS(id).slice(2)) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, file.includes('chat-projects') ? '{}' : `${id} ${path.basename(file)}`);
  }
}
const contents = async (id: string) =>
  Promise.all(PARTS(id).filter(file => !file.includes('summaries')).map(file => fs.readFile(file, 'utf8').catch(() => 'missing')));

/** Everything that changes files stops working after `moves` renames, as when the process is killed there. */
function killAfter(moves: number): () => boolean {
  let left = moves;
  let dead = false;
  const rename = fs.rename.bind(fs);
  const killed = () => Object.assign(new Error('killed'), { code: 'KILLED' });
  jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (dead) throw killed();
    if (!String(from).includes('.tmp') && left-- === 0) { dead = true; throw killed(); }
    await rename(from, to);
  });
  for (const name of ['rm', 'mkdir', 'writeFile', 'unlink'] as const) {
    const real = (fs[name] as (...args: unknown[]) => Promise<unknown>).bind(fs);
    jest.spyOn(fs, name).mockImplementation((async (...args: unknown[]) => {
      if (dead) throw killed();
      return real(...args);
    }) as never);
  }
  return () => dead;
}

beforeEach(async () => {
  await newChatFolder();
  server = startServer();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await removeChatFolder();
});

it('takes a chat with everything that belongs to it and brings it back as it was', async () => {
  await wholeChat('chat', { title: 'Garden plan', updatedAt: 5_000 });
  await saveChat(server, 'chat', { title: 'Garden plan', updatedAt: 9_000 });
  const before = await contents('chat');
  await remove('chat');
  expect(await Promise.all(PARTS('chat').map(exists))).toEqual(PARTS('chat').map(() => false));
  expect([await live(), await deleted()]).toEqual([[], ['chat']]);

  server = startServer();
  expect(await deleted()).toEqual(['chat']);
  expect((await server.trash.deletedConversations()).get('chat')!.summary.title).toBe('Garden plan');
  expect(await restore('chat')).toEqual(['chat']);
  expect(await contents('chat')).toEqual(before);
  expect([await live(), await deleted()]).toEqual([['chat'], []]);
  expect((await server.index.openConversationIndex()).get('chat')!.finishedAt).toBe(5_000);
  await expect(fs.readdir(inDb('conversation-trash'))).resolves.toEqual([]);
});

it('forgets the responses that wait for a caller in the chat', async () => {
  const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);
  const waiting = (chat: string) => inDb('..', 'waiting-responses', `${Date.now() + 60_000}-${digest('r')}-${digest(chat)}.jsonl.gz`);
  const [mine, other] = [waiting('chat'), waiting('other')];
  await fs.mkdir(path.dirname(mine), { recursive: true });
  for (const file of [mine, other]) await fs.writeFile(file, '');
  await saveChat(server, 'chat');
  await remove('chat');
  expect([await exists(mine), await exists(other)]).toEqual([false, true]);
});

it('takes back what was allowed for good in the chat', async () => {
  await saveChat(server, 'chat');
  const { allowForGood, permissionsView } = jest.requireActual<typeof import('@/backend/services/approvals/permissions')>('@/backend/services/approvals/permissions');
  await allowForGood({ app: 'mail', tool: 'send', reason: 'appSend', place: { chat: 'chat' } });
  expect((await permissionsView()).permissions).toHaveLength(1);
  await remove('chat');
  await restore('chat');
  expect((await permissionsView()).permissions).toEqual([]);
});

it('answers the same request the same way again', async () => {
  await saveChat(server, 'chat');
  expect([...(await remove('chat')).deleted]).toEqual(['chat']);
  expect([...(await remove('chat')).deleted]).toEqual(['chat']);
  expect(await deleted()).toEqual(['chat']);
  expect(await restore('chat')).toEqual(['chat']);
  expect(await restore('chat')).toEqual(['chat']);
  expect(await restore('nobody')).toEqual([]);
});

it('knows and brings back a chat although FLUJO ended before the list knew of its deletion', async () => {
  await wholeChat('chat');
  await live();
  const list = inDb('conversation-index.json');
  await waitUntil(() => exists(list), { waitingFor: 'the saved list' });
  const beforeTheDeletion = await fs.readFile(list, 'utf8');
  expect(beforeTheDeletion).toContain('"chat"');
  await remove('chat');
  server = startServer();
  await fs.writeFile(list, beforeTheDeletion);
  expect([await live(), await deleted()]).toEqual([[], ['chat']]);
  server = startServer();
  await fs.writeFile(list, beforeTheDeletion);
  expect(await restore('chat')).toEqual(['chat']);
  expect(await exists(PARTS('chat')[0])).toBe(true);
});

describe('when the process ends in the middle', () => {
  const ALL_MOVES = PART_FILES('chat').length;
  const afterEachMove = Array.from({ length: ALL_MOVES + 1 }, (_none, moves) => moves);

  it.each(afterEachMove)('a deletion leaves the chat either there or in the trash, and never loses a part (%i moves)', async (moves) => {
    await wholeChat('chat');
    const before = await contents('chat');
    const killed = killAfter(moves);
    await remove('chat');
    expect(killed()).toBe(moves < ALL_MOVES);
    jest.restoreAllMocks();
    server = startServer();
    const there = (await live()).includes('chat');
    expect((await deleted()).includes('chat')).toBe(!there);
    if (!there) expect(await restore('chat')).toEqual(['chat']);
    expect(await contents('chat')).toEqual(before);
  });

  it.each(afterEachMove)('bringing back goes on where it stopped (%i moves)', async (moves) => {
    await wholeChat('chat');
    const before = await contents('chat');
    await remove('chat');
    const killed = killAfter(moves);
    await restore('chat').catch(() => undefined);
    expect(killed()).toBe(moves < ALL_MOVES);
    jest.restoreAllMocks();
    server = startServer();
    await server.index.listConversationSummaries();
    expect(await restore('chat')).toEqual(['chat']);
    expect(await contents('chat')).toEqual(before);
    expect(await live()).toContain('chat');
  });
});

it('never writes over what came to the place of a deleted chat', async () => {
  await wholeChat('chat');
  await remove('chat');
  await fs.mkdir(inDb('run-resources', 'chat'), { recursive: true });
  await fs.writeFile(inDb('run-resources', 'chat', 'late.png'), 'written after the deletion');
  await restore('chat');
  expect(await fs.readFile(inDb('run-resources', 'chat', 'picture.png'), 'utf8')).toBe('chat picture.png');
  const kept = await fs.readdir(inDb('conversation-trash'), { recursive: true });
  expect(kept.some(file => file.endsWith('late.png'))).toBe(true);
  expect(await deleted()).toEqual([]);
});

it('brings back only the helpers that were deleted together with the chat', async () => {
  await saveChat(server, 'chat');
  await saveChat(server, 'early', { parentConversationId: 'chat' });
  await saveChat(server, 'late', { parentConversationId: 'chat' });
  await saveChat(server, 'later', { parentConversationId: 'late' });
  await remove('early');
  await aMomentLater();
  expect([...(await remove('chat')).deleted].sort()).toEqual(['chat', 'late', 'later']);
  await restore('chat');
  expect(await live()).toEqual(['chat', 'late', 'later']);
  expect(await deleted()).toEqual(['early']);
});

describe('a chat that works', () => {
  it('is stopped before it goes', async () => {
    const state = chatState('chat', { status: 'running' });
    await saveChat(server, 'chat', { status: 'running' });
    server.states.getConversationStates().set('chat', state);
    server.bus.emit('chat', { type: 'run:start', flowId: 'agent' });
    const { withConversationExecutionLock } =
      jest.requireActual<typeof import('@/backend/execution/flow/conversationExecutionLock')>('@/backend/execution/flow/conversationExecutionLock');
    const run = withConversationExecutionLock('chat', async () => { await waitUntil(() => state.isCancelled === true); });
    await remove('chat');
    await run;
    expect(await deleted()).toEqual(['chat']);
  });

  it('brings its result to nobody any more when it comes back', async () => {
    await saveChat(server, 'chat', { status: 'completed', resultFor: [{ id: 'other', message: 'm' }] as never });
    server = startServer();
    await remove('chat');
    await restore('chat');
    const row = (await server.index.openConversationIndex()).get('chat')!;
    expect(row).toMatchObject({ id: 'chat', status: 'completed' });
    expect(row.owesResult).toBeUndefined();
    const saved = JSON.parse(await fs.readFile(inDb('conversations', 'chat.json'), 'utf8')) as SharedState;
    expect(saved.resultFor).toBeUndefined();
  });

  it('is deleted although its last log lines could not be written', async () => {
    await wholeChat('chat');
    const log = jest.requireActual<typeof import('@/backend/execution/flow/conversationLog')>('@/backend/execution/flow/conversationLog');
    const appending = jest.spyOn(fs, 'open').mockRejectedValue(Object.assign(new Error('broken disk'), { code: 'EIO' }));
    server.states.getConversationStates().set('chat', chatState('chat'));
    server.bus.emit('chat', { type: 'message', message: { id: 'm', role: 'user', content: 'x' }, messageOrigin: 'internal' } as never);
    await log.flushConversationLogForRead('chat');
    appending.mockRestore();
    expect((await remove('chat')).kept.size).toBe(0);
    expect(await deleted()).toEqual(['chat']);
  });
});

describe('Personas', () => {
  const persona = (id: string, state = {}) => putChatFile(id, { personaTargetId: 'p1', ...state })
    .then(() => server.index.refreshConversationInIndex(id));

  it('keep a helper of a chat that is deleted, and it stands on its own', async () => {
    await saveChat(server, 'chat');
    await persona('helper', { parentConversationId: 'chat' });
    const result = await remove('chat');
    expect([[...result.deleted], [...result.kept.keys()]]).toEqual([['chat'], []]);
    expect(await live()).toEqual(['helper']);
  });

  it('take their deleted chats with them for good', async () => {
    await persona('hers');
    await saveChat(server, 'mine');
    await remove('hers', 'mine');
    expect(await deleted()).toEqual(['hers', 'mine']);
    await server.trash.emptyConversationTrash(summary => summary.personaId === 'p1');
    expect(await deleted()).toEqual(['mine']);
  });
});

it('keeps the marks of a chat until its last version is gone for good', async () => {
  await saveChat(server, 'chat');
  await saveChat(server, 'corrected', versionOf('chat'));
  await server.marks.changeConversationMarks([{ id: 'chat', marks: { archivedAt: 5 } }]);
  const marks = async () => (await server.marks.loadConversationMarks()).marks;
  await server.deletion.deleteConversations(['chat'], 'with-owner-rules', 'only-these');
  await server.trash.emptyConversationTrash(all);
  expect(await marks()).toEqual({ chat: { archivedAt: 5 } });
  await remove('corrected');
  await server.trash.emptyConversationTrash(all);
  expect(await marks()).toEqual({});
});

it('deletes a chat whose files cannot move yet, and moves them with a later try', async () => {
  await wholeChat('stuck');
  await saveChat(server, 'fine');
  const rename = fs.rename.bind(fs);
  const failing = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(from).endsWith('stuck.json')) throw Object.assign(new Error('no'), { code: 'EIO' });
    await rename(from, to);
  });
  const result = await remove('stuck', 'fine');
  expect([[...result.deleted].sort(), result.kept.size]).toEqual([['fine', 'stuck'], 0]);
  expect([await live(), await deleted(), await exists(PARTS('stuck')[0])]).toEqual([[], ['fine', 'stuck'], true]);
  failing.mockRestore();
  await server.trash.deletedChatsMoved();
  expect([await deleted(), await exists(PARTS('stuck')[0])]).toEqual([['fine', 'stuck'], false]);
  expect(await restore('stuck', 'fine')).toEqual(['stuck', 'fine']);
});

describe('while the chats are read for the first list', () => {
  /** The newest is known, and the disk gives no older one until the test lets it. */
  async function onlyTheNewestIsRead(): Promise<() => void> {
    const chats: Array<[string, Partial<SharedState>]> = [
      ['helper', { parentConversationId: 'mine' }], ['first', {}], ['other', {}], ['mine', { ...versionOf('first'), status: 'running' }],
    ];
    for (const [at, [id, state]] of chats.entries()) {
      await putChatFile(id, state);
      await fs.utimes(PARTS(id)[0], 1_000 + at, 1_000 + at);
    }
    const { promise: held, resolve: letGo } = Promise.withResolvers<void>();
    const open = fs.open.bind(fs);
    jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      if (['other', 'first', 'helper'].some(id => String(args[0]).endsWith(path.join('conversations', `${id}.json`)))) await held;
      return open(...args);
    });
    expect(await live()).toEqual(['mine']);
    return letGo;
  }
  const working = () => {
    const state = chatState('mine', { ...versionOf('first'), status: 'running' });
    server.states.getConversationStates().set('mine', state);
    return state;
  };
  const removeMine = () => server.deletion.deleteConversations(['mine'], 'with-owner-rules', 'versions-and-helpers');

  it('a chat is stopped and gone at once, and what belongs to it follows as it is read', async () => {
    const letGo = await onlyTheNewestIsRead();
    const state = working();
    expect([...(await removeMine()).deleted]).toEqual(['mine']);
    expect([state.isCancelled, await live()]).toEqual([true, []]);
    letGo();
    await waitUntil(async () => (await deleted()).length === 3);
    await server.index.openWholeConversationIndex();
    expect([await live(), await deleted()]).toEqual([['other'], ['first', 'helper', 'mine']]);
    expect(await restore('mine')).toEqual(['mine']);
    expect(await live()).toEqual(['first', 'helper', 'mine', 'other']);
  });

  it('nothing follows a chat that is back by then', async () => {
    const letGo = await onlyTheNewestIsRead();
    await removeMine();
    expect(await restore('mine')).toEqual(['mine']);
    letGo();
    await server.index.openWholeConversationIndex();
    await server.trash.deletedChatsMoved();
    expect([await live(), await deleted()]).toEqual([['first', 'helper', 'mine', 'other'], []]);
  });
});

describe('before the files of deleted chats have moved', () => {
  const MANY = Array.from({ length: 30 }, (_none, at) => `chat-${at}`);
  const removeAtOnce = (...ids: string[]) => server.deletion.deleteConversations(ids, 'with-owner-rules', 'helpers-too');
  const held = () => {
    const rename = fs.rename.bind(fs);
    const over = Promise.withResolvers<void>();
    const moved: string[] = [];
    jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).includes('conversation-trash') && !String(from).includes('.tmp')) { await over.promise; moved.push(String(from)); }
      await rename(from, to);
    });
    return { letGo: over.resolve, moved };
  };

  it('they are deleted for everybody who asks', async () => {
    for (const id of MANY) await saveChat(server, id);
    const { letGo } = held();
    await removeAtOnce(...MANY);
    expect([await live(), (await deleted()).length]).toEqual([[], MANY.length]);
    const files = jest.requireActual<typeof import('@/backend/execution/flow/conversationFiles')>('@/backend/execution/flow/conversationFiles');
    expect(await files.listConversationIds()).toEqual([]);
    expect(await files.loadConversationFile('chat-1', undefined)).toBeUndefined();
    expect(await files.conversationFileStats('chat-1')).toBeNull();
    letGo();
    await server.trash.deletedChatsMoved();
  });

  it('they come back without a file that moves', async () => {
    for (const id of MANY) await saveChat(server, id);
    const { letGo, moved } = held();
    await removeAtOnce(...MANY);
    const back = restore(...MANY);
    await waitUntil(async () => (await live()).length >= MANY.length - 1);
    await server.indexes.saveIndexesNow();
    letGo();
    expect(await back).toEqual(MANY);
    expect([(await live()).length, await deleted()]).toEqual([MANY.length, []]);
    await server.trash.deletedChatsMoved();
    expect(moved.filter(file => !file.endsWith('chat-0.json'))).toEqual([]);
    server = startServer();
    await waitUntil(async () => (await live()).length === MANY.length, { waitingFor: 'the chat the saved list did not know yet' });
    expect(await deleted()).toEqual([]);
  });

  it('a chat comes back at once although the disk is full, and stays back after a restart', async () => {
    for (const id of MANY.slice(0, 2)) await saveChat(server, id);
    const rename = fs.rename.bind(fs);
    let full = false;
    jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      const movesToTrash = String(to).includes('conversation-trash');
      if (movesToTrash && !String(from).includes('.tmp')) throw Object.assign(new Error('stuck'), { code: 'EIO' });
      if (movesToTrash && full) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      await rename(from, to);
    });
    const named = async () => {
      const [list] = (await fs.readdir(inDb('conversation-trash'))).filter(name => name.endsWith('.json'));
      return (JSON.parse(await fs.readFile(inDb('conversation-trash', list), 'utf8')) as { ids: string[] }).ids;
    };
    await removeAtOnce(...MANY.slice(0, 2));
    full = true;
    expect(await restore('chat-0')).toEqual(['chat-0']);
    expect(await named()).toEqual(['chat-0', 'chat-1']);
    full = false;
    await waitUntil(async () => (await named()).join() === 'chat-1', { waitingFor: 'the list of deleted chats to be stored' });
    jest.restoreAllMocks();
    server = startServer();
    expect([await live(), await deleted()]).toEqual([['chat-0'], ['chat-1']]);
  });

  it('they stay deleted when FLUJO ends there, and the files follow after its start', async () => {
    for (const id of MANY) await wholeChat(id);
    const before = await contents('chat-7');
    const { letGo } = held();
    await removeAtOnce(...MANY);
    server = startServer();
    expect([await live(), (await deleted()).length]).toEqual([[], MANY.length]);
    letGo();
    jest.restoreAllMocks();
    await server.trash.deletedChatsMoved();
    expect(await exists(PARTS('chat-7')[0])).toBe(false);
    expect((await fs.readdir(inDb('conversation-trash'))).filter(name => name.endsWith('.json'))).toEqual([]);
    expect(await restore('chat-7')).toEqual(['chat-7']);
    expect(await contents('chat-7')).toEqual(before);
  });

  it('emptying the trash takes them too', async () => {
    for (const id of MANY.slice(0, 3)) await saveChat(server, id);
    await removeAtOnce(...MANY.slice(0, 3));
    await server.trash.emptyConversationTrash(all);
    server = startServer();
    expect([await live(), await deleted()]).toEqual([[], []]);
  });
});

describe('a full disk', () => {
  const full = (while_: () => boolean | Promise<boolean>) => {
    const mkdir = fs.mkdir.bind(fs);
    jest.spyOn(fs, 'mkdir').mockImplementation((async (...args: Parameters<typeof fs.mkdir>) => {
      if (String(args[0]).includes('trash') && await while_()) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      return mkdir(...args);
    }) as typeof fs.mkdir);
  };

  it('lets the oldest trash go first', async () => {
    for (const id of ['oldest', 'older', 'now']) await saveChat(server, id);
    await remove('oldest');
    await aMomentLater();
    await remove('older');
    full(async () => (await fs.readdir(inDb('conversation-trash'))).some(name => name.endsWith('-oldest')));
    expect((await remove('now')).kept.size).toBe(0);
    expect(await deleted()).toEqual(['now', 'older']);
  });

  it('never keeps a chat from being deleted', async () => {
    await wholeChat('chat');
    full(() => true);
    expect((await remove('chat')).kept.size).toBe(0);
    expect([await live(), await deleted()]).toEqual([[], []]);
    expect(await Promise.all(PARTS('chat').map(exists))).toEqual(PARTS('chat').map(() => false));
  });
});

it('keeps the helper tasks of a chat while it can come back, and removes them with it for good', async () => {
  await wholeChat('chat');
  await wholeChat('other');
  const [task, foreign] = [inDb('subflow-tasks', 'task.json'), inDb('subflow-tasks', 'foreign.json')];
  await fs.mkdir(path.dirname(task), { recursive: true });
  await fs.writeFile(task, JSON.stringify({ taskId: 'task', originConversationId: 'chat', status: 'completed', updatedAt: 1 }));
  await fs.writeFile(foreign, JSON.stringify({ taskId: 'foreign', originConversationId: 'other', status: 'completed', updatedAt: 1 }));
  await remove('chat');
  expect(await exists(task)).toBe(true);
  await server.trash.emptyConversationTrash(all);
  expect([await exists(task), await exists(foreign)]).toEqual([false, true]);
});

describe('a record that cannot be removed', () => {
  const task = () => inDb('subflow-tasks', 'task.json');
  let locked = true;
  beforeEach(async () => {
    locked = true;
    await fs.mkdir(path.dirname(task()), { recursive: true });
    await fs.writeFile(task(), JSON.stringify({ taskId: 'task', originConversationId: 'chat', status: 'completed', updatedAt: 1 }));
    const unlink = fs.unlink.bind(fs);
    jest.spyOn(fs, 'unlink').mockImplementation(async (file) => {
      if (locked && String(file).endsWith('task.json')) throw Object.assign(new Error('locked'), { code: 'EPERM' });
      await unlink(file);
    });
  });

  it('keeps its chat in the trash, and nothing else, until it can go', async () => {
    for (const id of ['chat', 'other']) await saveChat(server, id);
    await server.marks.changeConversationMarks([{ id: 'chat', marks: { pinned: true } }, { id: 'other', marks: { pinned: true } }]);
    await remove('chat', 'other');
    await expect(server.trash.emptyConversationTrash(all)).rejects.toThrow();
    expect(await deleted()).toEqual(['chat']);
    expect(Object.keys((await server.marks.loadConversationMarks()).marks)).toEqual(['chat']);

    locked = false;
    await server.trash.emptyConversationTrash(all);
    expect([await deleted(), await exists(task())]).toEqual([[], false]);
    expect((await server.marks.loadConversationMarks()).marks).toEqual({});
  });

  it('is tried again by itself after the thirty days', async () => {
    const timeout = setTimeout;
    const waits: Array<() => void> = [];
    jest.spyOn(global, 'setTimeout').mockImplementation(((over: () => void, ms = 0) => {
      if (ms < 60_000) return timeout(over, ms);
      waits.push(over);
      return { unref: () => {} };
    }) as never);
    const folder = inDb('conversation-trash', `${Date.now() - 31 * 24 * 60 * 60 * 1_000}-chat`, 'conversations');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'chat.json'), JSON.stringify(chatState('chat')));
    server.trash.startConversationTrash();
    await waitUntil(() => waits.length === 1);
    expect(await exists(folder)).toBe(true);
    locked = false;
    waits[0]();
    await waitUntil(async () => !await exists(folder));
    expect(await exists(task())).toBe(false);
  });

  it('never keeps a full disk from taking the next chat', async () => {
    for (const id of ['chat', 'now']) await saveChat(server, id);
    await remove('chat');
    const mkdir = fs.mkdir.bind(fs);
    jest.spyOn(fs, 'mkdir').mockImplementation((async (...args: Parameters<typeof fs.mkdir>) => {
      if (String(args[0]).includes('trash')) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      return mkdir(...args);
    }) as typeof fs.mkdir);
    expect((await remove('now')).kept.size).toBe(0);
    expect(await live()).toEqual([]);
  });
});

it('reads no chat of the trash again while many chats are deleted', async () => {
  const ids = Array.from({ length: 12 }, (_none, at) => `chat-${at}`);
  for (const id of ids) await saveChat(server, id);
  await deleted();
  const readdir = jest.spyOn(fs, 'readdir');
  const readFile = jest.spyOn(fs, 'readFile');
  await remove(...ids);
  expect(await deleted()).toHaveLength(ids.length);
  expect(readdir.mock.calls.filter(([folder]) => String(folder).includes('trash'))).toEqual([]);
  expect(readFile.mock.calls.filter(([file]) => String(file).includes('trash'))).toEqual([]);
});

it('puts a try of an agent away once nobody used it for as long as deleted things are kept', async () => {
  const long = Date.now() - 31 * 24 * 60 * 60 * 1000;
  await saveChat(server, 'old-try', { isTry: true, updatedAt: long });
  await saveChat(server, 'new-try', { isTry: true, updatedAt: Date.now() });
  await saveChat(server, 'old-work', { updatedAt: long });
  await saveChat(server, 'first-words', { isTry: true, updatedAt: long });
  await saveChat(server, 'better-words', { isTry: true, updatedAt: Date.now(), versionOf: { first: 'first-words', chat: 'first-words', replaces: 'm1' } });
  server.trash.startConversationTrash();
  await waitUntil(async () => (await deleted()).includes('old-try'), { waitingFor: 'the old try to be deleted' });
  expect(await live()).toEqual(expect.arrayContaining(['new-try', 'old-work', 'first-words', 'better-words']));
  expect(await live()).not.toContain('old-try');
});

describe('the thirty days', () => {
  const DAY = 24 * 60 * 60 * 1_000;
  const oldChat = async (id: string, days: number) => {
    const folder = inDb('conversation-trash', `${Date.now() - days * DAY}-${id}`, 'conversations');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, `${id}.json`), JSON.stringify(chatState(id)));
  };
  const inTrash = async () => (await fs.readdir(inDb('conversation-trash'))).map(name => name.replace(/^\d+-/, '')).sort();

  it('are over at the start of the server for old chats and for folders without a chat, and their marks go too', async () => {
    await oldChat('old', 31);
    await oldChat('young', 29);
    await fs.mkdir(inDb('conversation-trash', `${Date.now() - 31 * DAY}-rest`));
    await server.marks.changeConversationMarks([{ id: 'old', marks: { pinned: true } }, { id: 'young', marks: { pinned: true } }]);
    server.trash.startConversationTrash();
    await waitUntil(async () => (await inTrash()).length === 1);
    expect(await inTrash()).toEqual(['young']);
    await waitUntil(async () => Object.keys((await server.marks.loadConversationMarks()).marks).length === 1);
  });

  it('are counted right although a timer cannot wait that long', async () => {
    await saveChat(server, 'chat');
    const [timeout, now] = [setTimeout, Date.now];
    const waits: Array<{ over: () => void; ms: number }> = [];
    let passed = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => now() + passed);
    jest.spyOn(global, 'setTimeout').mockImplementation(((over: () => void, ms = 0) => {
      if (ms < DAY) return timeout(over, ms);
      waits.push({ over, ms });
      return { unref: () => {} };
    }) as never);
    const waitOver = () => { const wait = waits.pop()!; passed += wait.ms; wait.over(); return wait.ms; };
    await remove('chat');
    expect(waitOver()).toBeLessThan(2 ** 31);
    await waitUntil(() => waits.length === 1);
    expect(await inTrash()).toEqual(['chat']);
    waitOver();
    expect(Math.round(passed / DAY)).toBe(30);
    await waitUntil(async () => (await inTrash()).length === 0);
  });

  it('do not hold up the start, and one folder that cannot be removed does not keep the others', async () => {
    await oldChat('stuck', 40);
    await oldChat('fine', 35);
    const rm = fs.rm.bind(fs);
    jest.spyOn(fs, 'rm').mockImplementation(async (...args) => {
      if (String(args[0]).endsWith('-stuck')) throw Object.assign(new Error('no'), { code: 'EIO' });
      await rm(...args);
    });
    expect(server.trash.startConversationTrash()).toBeUndefined();
    await waitUntil(async () => (await inTrash()).join() === 'stuck');
  });
});
