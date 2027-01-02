/**
 * @jest-environment node
 */
import { promises as fs } from 'node:fs';
import { chatGroupOf, chatStateOf, isUnread, type ConversationListItem } from '@/shared/types/chatPage';
import { chatState, inDb, newChatFolder, putChatFile, removeChatFolder, saveChat, startServer, type ChatServer } from '../helpers/chatServer';

let server: ChatServer;
const everything = { limit: 1_000 };
const rows = async (query = {}, personas = true) => {
  const { groups, rows: others } = await server.list.readChatList(query, everything, personas);
  return [...groups.needsYou, ...groups.working, ...groups.automations, ...others];
};
const row = async (id: string) => (await rows({ view: 'all' })).find(item => item.id === id) as ConversationListItem;
const works = (id: string, state = {}) => {
  server.states.getConversationStates().set(id, chatState(id, { status: 'running', ...state }));
  server.bus.emit(id, { type: 'run:start', flowId: 'agent' });
};

beforeEach(async () => {
  await newChatFolder();
  server = startServer();
});
afterEach(removeChatFolder);

describe('what needs the person', () => {
  const registry = () =>
    jest.requireActual<typeof import('@/backend/execution/flow/toolApprovalRegistry')>('@/backend/execution/flow/toolApprovalRegistry');
  const call = (id: string, name: string) => ({ id, type: 'function' as const, function: { name, arguments: '{}' } });

  it.each(['answered', 'withdrawn', 'cleared'] as const)('is over when a live approval was %s', async how => {
    await saveChat(server, 'chat', { status: 'running' });
    works('chat');
    registry().registerPendingApproval('chat', call('c1', 'send_mail'), () => {});
    expect(await row('chat')).toMatchObject({ waitingFor: 'approval', waitingText: 'send_mail' });
    expect(chatStateOf(await row('chat'))).toBe('needs-you');

    const from = server.index.touchConversationsInIndex([]);
    if (how === 'answered') registry().resolvePendingApproval('chat', 'c1', { approved: true });
    else if (how === 'withdrawn') registry().withdrawPendingApproval('chat', 'c1');
    else registry().clearPendingApprovals('chat');
    expect(server.index.conversationsChangedSince(from)).toEqual(['chat']);
    expect(chatStateOf(await row('chat'))).toBe('working');
  });

  it('leaves only an explicit outside-program tool wait out of Needs you after FLUJO restarts', async () => {
    await rows();
    const interrupted = {
      source: 'chat' as const, modelCaller: 'outside-app' as const, status: 'error' as const, updatedAt: Date.now() + 1_000,
      recovery: { classification: 'interrupted', manualActionRequired: true } as never,
      lastResponse: { success: false, error: 'Execution was interrupted before it reached a terminal boundary.' },
    };
    await saveChat(server, 'outside', { ...interrupted, recovery: { classification: 'interrupted', waitsForProgram: true, manualActionRequired: true } as never });
    await saveChat(server, 'unknown-effect', interrupted);
    server = startServer();
    await server.index.openWholeConversationIndex();

    const answer = await server.list.readChatList({}, everything, true);
    const outside = await row('outside');
    expect(answer.groups.needsYou.map(({ id }) => id)).toContain('unknown-effect');
    expect(answer.groups.needsYou.map(({ id }) => id)).not.toContain('outside');
    expect(outside).toMatchObject({ status: 'error', waitingFor: 'program' });
    expect(await row('unknown-effect')).toMatchObject({ status: 'error', waitingFor: 'decision' });
    expect([chatStateOf(outside), chatGroupOf(outside)]).toEqual(['paused', 'others']);
  });

  it('still waits when one of two questions was answered', async () => {
    const questions =
      jest.requireActual<typeof import('@/backend/services/questionRegistry')>('@/backend/services/questionRegistry');
    await saveChat(server, 'chat', { status: 'running' });
    works('chat');
    const ask = (id: string, prompt: string) => questions.registerPendingQuestion('chat', id,
      [{ question: prompt, prompt, options: ['yes', 'no'] } as never]);
    const first = ask('q1', 'Round\nor square?');
    const second = ask('q2', 'Red?');
    expect(await row('chat')).toMatchObject({ waitingFor: 'question', waitingText: 'Round or square?' });
    questions.declinePendingQuestion('chat', 'q1');
    await first;
    expect(await row('chat')).toMatchObject({ waitingFor: 'question', waitingText: 'Red?' });
    questions.declinePendingQuestion('chat', 'q2');
    await second;
    expect((await row('chat')).waitingFor).toBeUndefined();
  });

  it('is a saved approval, also after a restart, since the time it was asked', async () => {
    const parked = {
      status: 'awaiting_tool_approval' as const, pendingToolCalls: [call('c1', 'mcp_pay_ab12cd')] as never,
      toolNameMap: { mcp_pay_ab12cd: { server: 'bank', tool: 'pay' } },
    };
    await saveChat(server, 'chat', { ...parked, updatedAt: 5_000 });
    await saveChat(server, 'chat', { ...parked, title: 'Renamed', updatedAt: 9_000 });
    await server.indexes.saveIndexesNow();
    server = startServer();
    expect(await row('chat')).toMatchObject({ title: 'Renamed', waitingFor: 'approval', waitingSince: 5_000, waitingText: 'pay' });
  });

  it('names the tool as its app calls it, also when only the call itself knows that', async () => {
    const held = { ...call('c1', 'mcp_write_file_dhmuac'), asks: { tool: 'write_file', app: 'files', reason: 'every' } };
    await saveChat(server, 'chat', { status: 'awaiting_tool_approval', pendingToolCalls: [held] as never });
    expect(await row('chat')).toMatchObject({ waitingFor: 'approval', waitingText: 'write_file' });
  });

  it('is a question a run asked before a restart ended it', async () => {
    const skill = { name: 'Colours', description: '' };
    const asked = { kind: 'question', id: 'q1', askedAt: 5_000, askedBy: { kind: 'model' }, text: 'Red?', questions: [{ prompt: 'Red?', options: ['yes', 'no'], skill }] };
    await saveChat(server, 'chat', { status: 'running', pendingInputs: [asked] as never, updatedAt: 9_000 });
    server = startServer();
    expect(await row('chat')).toMatchObject({ status: 'awaiting_tool_approval', waitingFor: 'question', waitingSince: 5_000, waitingText: 'Red?', waitingAbout: { skill } });
    expect(chatStateOf(await row('chat'))).toBe('needs-you');
  });

  it('lifts the chat of a helper that asks, and counts the helpers', async () => {
    await saveChat(server, 'chat');
    await saveChat(server, 'helper', { parentConversationId: 'chat', status: 'running' });
    await saveChat(server, 'deeper', { parentConversationId: 'helper', status: 'running' });
    works('helper', { parentConversationId: 'chat' });
    works('deeper', { parentConversationId: 'helper' });
    registry().registerPendingApproval('deeper', call('c1', 'delete_file'), () => {});
    expect((await rows()).map(item => item.id)).toEqual(['chat']);
    expect(await row('chat')).toMatchObject({ waitingFor: 'approval', waitingText: 'delete_file', helpers: { total: 2, working: 1, waiting: 1 } });
    expect(await server.list.readChatHelpers('chat', true)).toMatchObject([
      { id: 'helper', parentConversationId: 'chat', children: [{ id: 'deeper', children: [] }] },
    ]);
  });
});

describe('how a chat is shown', () => {
  it('says how many take part in a meeting, without those who only help one of them', async () => {
    await saveChat(server, 'meeting', { source: 'meeting' });
    await saveChat(server, 'critic', { parentConversationId: 'meeting' });
    await saveChat(server, 'planner', { parentConversationId: 'meeting' });
    await saveChat(server, 'reader', { parentConversationId: 'planner' });
    expect((await row('meeting')).helpers).toMatchObject({ total: 3, takePart: 2 });
  });

  it('does not say that it works when nobody works on it', async () => {
    const running = { status: 'running' as const, recovery: { classification: 'running' } as never };
    await saveChat(server, 'crashed', running);
    await saveChat(server, 'retrying', { status: 'error', recovery: { classification: 'retryable_failure' } as never });
    await saveChat(server, 'working', running);
    works('working', running);
    server.bus.emit('crashed', { type: 'tool:call', toolCallId: 't', name: 'dig' } as never);
    const states = Object.fromEntries((await rows()).map(item => [item.id, chatStateOf(item)]));
    expect(states).toEqual({ crashed: 'failed', retrying: 'failed', working: 'working' });
    expect((await row('crashed')).activity).toBeUndefined();
  });

  it('says what is done now: a step while it goes on, and otherwise that the AI thinks', async () => {
    await saveChat(server, 'chat', { status: 'running' });
    works('chat');
    const happens = (event: object) => server.bus.emit('chat', event as never);
    happens({ type: 'tool:call', toolCallId: 't', name: 'read_file', args: JSON.stringify({ path: 'src/page.tsx' }) });
    const reading = { key: 'chat.step.read', values: { target: 'src/page.tsx' } };
    expect((await row('chat')).activity).toEqual({ ...reading, startedAt: expect.any(Number) });
    happens({ type: 'tool:result', toolCallId: 'earlier', name: 'read_file', result: 'ok', isError: false });
    expect((await row('chat')).activity).toHaveProperty('startedAt');
    happens({ type: 'tool:result', toolCallId: 't', name: 'read_file', result: 'ok', isError: false });
    expect((await row('chat')).activity).toEqual({ key: 'chat.step.thought' });
    happens({ type: 'node:enter', node: { nodeId: 'n', nodeName: 'Agent', nodeType: 'process' } });
    expect((await row('chat')).activity).toEqual({ key: 'chat.step.thought' });
    happens({ type: 'tool:call', toolCallId: 'u', name: 'run_command', args: JSON.stringify({ command: 'npm test' }) });
    const testing = { key: 'chat.step.ran', values: { command: 'npm test' }, startedAt: expect.any(Number) };
    expect((await row('chat')).activity).toEqual(testing);
    for (const message of ['npm warn deprecated glob@7', '[command still running: 10s]']) {
      happens({ type: 'tool:progress', toolCallId: 'u', name: 'run_command', message });
      expect((await row('chat')).activity).toEqual(testing);
    }
    happens({ type: 'tool:result', toolCallId: 't', name: 'read_file', result: 'late', isError: false });
    expect((await row('chat')).activity).toEqual(testing);
    happens({ type: 'tool:progress', toolCallId: 'turn:0', name: 'subflow', message: 'I think' });
    expect((await row('chat')).activity).toBe('I think');
    happens({ type: 'run:done', status: 'completed' });
    expect((await row('chat')).activity).toBeUndefined();
  });

  it('names the step of a saved agent that works now', async () => {
    const agent = { status: 'running' as const, flowId: 'agent', flowSnapshot: { id: 'agent', name: 'Office', nodes: [], edges: [] } as never };
    await saveChat(server, 'chat', agent);
    works('chat', agent);
    const enters = (nodeName: string, nodeType = 'process') => server.bus.emit('chat', { type: 'node:enter', node: { nodeId: nodeName, nodeName, nodeType } } as never);
    enters('Researcher');
    server.bus.emit('chat', { type: 'tool:call', toolCallId: 't', name: 'read_file', args: JSON.stringify({ path: 'a.txt' }) } as never);
    enters('Writer');
    expect((await row('chat')).activity).toBe('Writer');
  });

  it('is at work with its team and its helpers also while nobody answers in it', async () => {
    await saveChat(server, 'chat');
    server.teams.noteTeamOfChat('chat', 'team-1', { isPaused: false, done: 2, total: 4 });
    expect(await row('chat')).toMatchObject({ status: 'completed', team: { isPaused: false, done: 2, total: 4 } });
    expect(chatStateOf(await row('chat'))).toBe('working');
    server.teams.noteTeamOfChat('chat', 'team-1', { isPaused: true, done: 2, total: 4 });
    expect(chatStateOf(await row('chat'))).toBe('paused');
    server.teams.noteTeamOfChat('chat', 'team-1', undefined);
    expect(chatStateOf(await row('chat'))).toBe('done');

    await saveChat(server, 'helper', { parentConversationId: 'chat', status: 'running' });
    works('helper', { parentConversationId: 'chat' });
    server.bus.emit('helper', { type: 'tool:call', toolCallId: 't', name: 'run_command', args: JSON.stringify({ command: 'npm test' }) } as never);
    expect(chatStateOf(await row('chat'))).toBe('working');
    expect((await row('chat')).activity).toMatchObject({ key: 'chat.step.ran', values: { command: 'npm test' } });
  });

  it.each([
    ['an AI over a key', { name: 'mcp_run_1w1ocya', tool: 'run', app: 'bash' }],
    ['an AI over a key on a machine with an older FLUJO', { name: 'mcp_run_1w1ocya' }],
    ['Claude', { name: 'mcp__bash__run', tool: 'run', app: 'bash' }],
    ['Claude with its own tool', { name: 'Bash' }],
    ['Codex', { name: 'exec_command' }],
    ['Antigravity', { name: 'run_command' }],
  ])('says in the same words what %s does', async (_ai, tool) => {
    await saveChat(server, 'chat', { status: 'running' });
    works('chat');
    server.bus.emit('chat', { type: 'tool:call', toolCallId: 't', ...tool, args: JSON.stringify({ command: 'echo hello' }) } as never);
    expect((await row('chat')).activity).toMatchObject({ key: 'chat.step.ran', values: { command: 'echo hello' } });
  });

  it('says when its AI is asked again while that does not answer, and tells it to who watches the list', async () => {
    await saveChat(server, 'chat', { status: 'running' });
    works('chat');
    await rows();
    const heard = jest.fn();
    const leave = server.index.watchConversationIndex(heard);
    server.bus.emit('chat', { type: 'recovery:retry', attempt: 2, retryAt: 60_000, failure: { message: 'Away' } } as never);
    expect(heard).toHaveBeenCalledTimes(1);
    expect((await row('chat')).retryAt).toBe(60_000);
    server.bus.emit('chat', { type: 'model:start' } as never);
    expect(heard).toHaveBeenCalledTimes(2);
    expect(await row('chat')).not.toHaveProperty('retryAt');
    leave();
  });

  it('is done, without news, when the person stopped it', async () => {
    await saveChat(server, 'chat', { status: 'error', recovery: { classification: 'cancelled' } as never, updatedAt: Date.now() + 1_000 });
    const stopped = await row('chat');
    expect([chatStateOf(stopped), isUnread(stopped)]).toEqual(['done', false]);
  });

  it('is news only when it finished after the person began to use the marks', async () => {
    await saveChat(server, 'old', { updatedAt: Date.now() - 1_000 });
    await rows();
    await saveChat(server, 'new', { updatedAt: Date.now() + 1_000 });
    expect([isUnread(await row('old')), isUnread(await row('new'))]).toEqual([false, true]);
    await server.marks.changeConversationMarks([{ id: 'new', marks: { seenAt: Date.now() + 2_000 } }]);
    expect(isUnread(await row('new'))).toBe(false);
    await server.marks.changeConversationMarks([{ id: 'new', marks: { seenAt: null } }]);
    expect(isUnread(await row('new'))).toBe(true);
  });

  it('stands on its own when the chat it helped is gone, and chats that name each other are not lost', async () => {
    await saveChat(server, 'orphan', { parentConversationId: 'gone' });
    await saveChat(server, 'one', { parentConversationId: 'two' });
    await saveChat(server, 'two', { parentConversationId: 'one' });
    const shown = await rows();
    expect(shown.map(item => item.id).sort()).toEqual(['one', 'orphan']);
    expect(shown.every(item => item.parentConversationId === undefined)).toBe(true);
  });

  it('says nothing about who owns it, and shows the chats of Personas only to the owner', async () => {
    await saveChat(server, 'mine');
    await putChatFile('persona', { personaTargetId: 'p1' });
    await server.index.refreshConversationInIndex('persona');
    expect((await rows({}, true)).map(item => item.id).sort()).toEqual(['mine', 'persona']);
    expect((await rows({}, false)).map(item => item.id)).toEqual(['mine']);
    expect(JSON.stringify(await rows())).not.toMatch(/personaOwned|p1/);
  });
});

describe('the pages', () => {
  it('begin with everything that needs the person or works, and go on behind the last row whatever changed', async () => {
    for (let at = 0; at < 9; at += 1) await saveChat(server, `chat-${at}`, { updatedAt: 1_000 + at });
    for (const id of ['w1', 'w2', 'w3']) { await saveChat(server, id, { status: 'running' }); works(id); }
    await server.marks.changeConversationMarks([{ id: 'chat-0', marks: { pinned: true } }]);

    const first = await server.list.readChatList({}, { limit: 4 }, true);
    expect(first.groups.working).toHaveLength(3);
    expect(first.rows.map(item => item.id)).toEqual(['chat-0', 'chat-8', 'chat-7', 'chat-6']);
    expect(first.total).toBe(12);

    await saveChat(server, 'chat-6', { updatedAt: 9_000 });
    await saveChat(server, 'chat-new', { updatedAt: 9_500 });
    const second = await server.list.readChatList({}, { limit: 4, cursor: first.nextCursor }, true);
    expect(second.rows.map(item => item.id)).toEqual(['chat-5', 'chat-4', 'chat-3', 'chat-2']);
    expect(second.groups).toEqual({ needsYou: [], working: [], automations: [] });
    const third = await server.list.readChatList({}, { limit: 4, cursor: second.nextCursor }, true);
    expect(third.rows.map(item => item.id)).toEqual(['chat-1']);
    expect(third.nextCursor).toBeUndefined();
    expect(first.rows.map(chatGroupOf)).toEqual(['pinned', 'others', 'others', 'others']);
  });

  it('by headings count every chat in the time zone of the person, and give only what is asked for', async () => {
    const at = (day: string) => Date.parse(`2026-${day}:00Z`);
    for (const [id, day] of [['a', '12-31T09:00'], ['b', '12-30T23:30'], ['c', '12-30T12:00'], ['d', '11-05T12:00'], ['e', '11-04T12:00'], ['f', '11-03T12:00']] as const) {
      await saveChat(server, id, { updatedAt: at(day), lastUserMessageAt: at(day) });
    }
    await saveChat(server, 'asks', { updatedAt: at('01-01T12:00'), status: 'awaiting_tool_approval', pendingToolCalls: [{ id: 'c', type: 'function', function: { name: 'mail', arguments: '{}' } }] });
    const ask = async (more: string) => {
      const { query, ...page } = server.list.chatListQueryOfUrl(new URLSearchParams(`by=day&today=2026-12-31&zone=Europe/Berlin&${more}`));
      const { groups, sections, read, rows, total } = await server.list.readChatList(query, page, true);
      return {
        needsYou: groups.needsYou.map(({ id }) => id), sections: sections!.map(({ key, count }) => `${key}: ${count}`), rows: rows.map(({ id }) => id).join(''), total,
        read: read!.map(({ key, rows: count, end }) => `${key}: ${count}${end ? ` and more behind ${end.id}` : ''}`),
      };
    };
    const known = { needsYou: ['asks'], sections: ['today: 2', 'yesterday: 1', 'month 2026-11: 3'], total: 7 };
    expect(await ask('limit=4')).toEqual({ ...known, rows: 'abcd', read: ['today: 2', 'yesterday: 1', 'month 2026-11: 1 and more behind d'] });
    expect(await ask('limit=2&closed=today,yesterday')).toEqual({ ...known, rows: 'de', read: ['month 2026-11: 2 and more behind e'] });
    expect(await ask(`limit=2&section=month 2026-11&after=${at('11-05T12:00')} d`)).toEqual({ ...known, rows: 'ef', read: ['month 2026-11: 2'] });
    expect(await ask('limit=3&section=today')).toEqual({ ...known, rows: 'abc', read: ['today: 2', 'yesterday: 1'] });
    expect(await ask('limit=1&again=month 2026-11:2')).toEqual({ ...known, rows: 'ade', read: ['today: 1 and more behind a', 'month 2026-11: 2 and more behind e'] });
    expect(await ask('limit=0')).toEqual({ ...known, rows: '', read: [] });
    expect(await ask('limit=3&section=gone')).toEqual({ ...known, rows: '', read: [] });
  });

  it('by headings refuse what does not fit, but not a time zone only the browser knows', () => {
    const read = (address: string) => server.list.chatListQueryOfUrl(new URLSearchParams(address));
    for (const wrong of ['by=size', 'by=day&today=soon', 'by=day&section=a;b', 'by=day&after=x', 'by=day&again=today', 'by=day&closed=', 'limit=0']) {
      expect(() => read(wrong)).toThrow(server.list.ChatListQueryError);
    }
    expect(read('by=day&zone=Moon/Crater&q=word')).toMatchObject({ query: { q: 'word' }, grouping: { by: 'day' } });
  });

  it('refuse a place they do not know', async () => {
    await expect(server.list.readChatList({}, { limit: 1, cursor: 'nonsense' }, true)).rejects.toThrow(server.list.ChatListQueryError);
  });

  it('read archived chats only when they are asked for, and name the ones that wait for the person', async () => {
    const waits = {
      status: 'awaiting_tool_approval' as const, pendingToolCalls: [{ id: 'c', type: 'function' as const, function: { name: 'send_mail', arguments: '{}' } }],
    };
    await saveChat(server, 'here');
    await saveChat(server, 'here-too', waits);
    await saveChat(server, 'put-away');
    await saveChat(server, 'put-away-too', waits);
    await server.marks.changeConversationMarks(['put-away', 'put-away-too'].map(id => ({ id, marks: { archivedAt: 1 } })));
    expect((await rows()).map(item => item.id)).toEqual(['here-too', 'here']);
    expect((await rows({ view: 'archived' })).map(item => item.id)).toEqual(['put-away-too', 'put-away']);
    const first = await server.list.readChatList({}, { limit: 1 }, true);
    expect(first).toMatchObject({ total: 2, archivedThatWait: [{ id: 'put-away-too', archivedAt: 1 }] });
  });
});

describe('a filter', () => {
  const read = (text: string) => server.list.chatListQueryOfUrl(new URLSearchParams(text));
  it('is read exactly', () => {
    expect(read('view=active&state=needs-you&from=5&limit=2&cursor=x&workspace=w'))
      .toEqual({ query: { view: 'active', state: 'needs-you', from: 5 }, limit: 2, cursor: 'x' });
  });
  it.each(['view=old', 'state=running', 'source=mail', 'from=soon', 'from=', 'limit=0', 'limit=x', 'colour=red', 'q=a&q=b', 'agent='])(
    'is refused when a part of it is not understood: %s', text => {
      expect(() => read(text)).toThrow(server.list.ChatListQueryError);
    });
});

it('has a failure under "Needs you" until each person has seen it, also after a restart', async () => {
  await rows();
  const needsYou = async () => (await server.list.readChatList({}, everything, true)).groups.needsYou.map(({ id }) => id);
  const { runWithAccountPrincipal } =
    jest.requireActual<typeof import('@/backend/services/accounts/context')>('@/backend/services/accounts/context');
  await runWithAccountPrincipal({ userId: 'someone-else' } as never, needsYou);
  await saveChat(server, 'run', { source: 'schedule', status: 'error', updatedAt: Date.now() + 1_000, lastError: { message: 'x', app: { kind: 'app-silent', app: 'shop' } } } as never);
  await saveChat(server, 'asks', { source: 'chat', status: 'awaiting_tool_approval', updatedAt: Date.now() + 1_000 });
  await saveChat(server, 'later', { source: 'schedule', status: 'error', updatedAt: Date.now() + 2_000 });
  expect(await needsYou()).toContain('run');
  await server.marks.changeConversationMarks(['run', 'later', 'asks'].map(id => ({ id, marks: { seenAt: Date.now() + 5_000 } })));
  expect(await needsYou()).toEqual(['asks']);
  await runWithAccountPrincipal({ userId: 'someone-else' } as never, async () => expect(await needsYou()).toEqual(['asks', 'later', 'run']));
  server = startServer();
  expect(await needsYou()).toEqual(['asks']);
  expect(await row('run')).toMatchObject({ status: 'error', lastError: { app: { kind: 'app-silent', app: 'shop' } } });
});

it('keeps two people apart', async () => {
  await saveChat(server, 'chat');
  await rows();
  await fs.readdir(inDb('conversation-marks'));
  await server.marks.changeConversationMarks([{ id: 'chat', marks: { pinned: true } }]);
  const { runWithAccountPrincipal } =
    jest.requireActual<typeof import('@/backend/services/accounts/context')>('@/backend/services/accounts/context');
  await runWithAccountPrincipal({ userId: 'someone-else' } as never, async () => {
    expect((await row('chat')).pinned).toBeUndefined();
    await server.marks.changeConversationMarks([{ id: 'chat', marks: { archivedAt: 5 } }]);
  });
  expect(await row('chat')).toMatchObject({ pinned: true });
  expect((await row('chat')).archivedAt).toBeUndefined();
});

it('leaves everything from before the sign-in with the one who turned it on, and nobody else', async () => {
  const accounts = jest.requireActual<typeof import('@/backend/services/accounts/admin')>('@/backend/services/accounts/admin');
  const { runWithAccountPrincipal } =
    jest.requireActual<typeof import('@/backend/services/accounts/context')>('@/backend/services/accounts/context');
  const needsYou = async () => (await server.list.readChatList({}, everything, true)).groups.needsYou.map(({ id }) => id);
  await rows();
  await saveChat(server, 'failed', { status: 'error', lastError: { message: 'The connection was lost' }, updatedAt: Date.now() + 1_000 } as never);
  await saveChat(server, 'liked', {});
  await server.marks.changeConversationMarks([{ id: 'liked', marks: { pinned: true } }]);
  expect(await needsYou()).toEqual(['failed']);

  const { createdAdmin } = await accounts.enableMultiUser({ name: 'ana', password: 'a long test pass phrase' }, { workspaces: ['default-workspace'] });
  const guest = await accounts.addUser({ name: 'ben', password: 'another long test phrase' }, createdAdmin!.id, Date.now() + 1);
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  await runWithAccountPrincipal({ userId: createdAdmin!.id } as never, async () => {
    expect(await needsYou()).toEqual(['failed']);
    expect(await row('liked')).toMatchObject({ pinned: true });
  });
  await runWithAccountPrincipal({ userId: guest.id } as never, async () => {
    expect(await needsYou()).toEqual([]);
    expect(await row('liked')).not.toMatchObject({ pinned: true });
  });
  jest.restoreAllMocks();
});
