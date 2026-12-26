import type { ChatTopic } from '@/frontend/chat/store';
import type { EventFacts } from '../../chat/standInServer';
import { StandInServer } from '../../chat/standInServer';
import { aWhile, openWindow, settle } from '../../chat/chatWindow';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const node = { nodeId: 'node-1' };
const todo = (id: string, status: 'pending' | 'done') => ({ id, content: `Task ${id}`, status, createdAt: 1, updatedAt: 1 });

async function openedChat() {
  const server = new StandInServer();
  server.addChat({ id: 'a' });
  server.addChat({ id: 'b' });
  const page = await openWindow(server, { chat: 'a' });
  return { server, page };
}

/** Which topics are another one after this. */
async function changedBy(happens: () => unknown, page: Awaited<ReturnType<typeof openWindow>>) {
  const before: Partial<Record<ChatTopic, number>> = { ...page.content()?.changes };
  await happens();
  await settle();
  const after: Partial<Record<ChatTopic, number>> = page.content()?.changes ?? {};
  return (Object.keys(after) as ChatTopic[]).filter(topic => after[topic] !== before[topic]);
}

describe('what a part reads by itself', () => {
  const cases: Array<[EventFacts, ChatTopic[]]> = [
    [{ type: 'goal:update' }, ['goal']],
    [{ type: 'team:update', teamId: 'team' }, ['team']],
    [{ type: 'workflow:update', runId: 'run', change: 'phase' }, ['workflows']],
    [{ type: 'resource:write', node, server: 'flujo', uri: 'flujo://run/a/1', source: 'capture' }, ['files']],
    [{ type: 'files:changed', files: [], count: 1 }, ['files']],
    [{ type: 'files:back', files: [], calls: [], by: 2 }, ['files']],
    [{ type: 'usage', node, usage: {} }, ['usage']],
    [{ type: 'model:dispatch', node }, []],
    [{ type: 'subflow:start', node }, ['helpers']],
    [{ type: 'message', depth: 1, message: { id: 'h', role: 'assistant', content: 'Done' } }, ['helpers']],
    [{ type: 'breakpoint:hit', node }, ['debugger']],
    [{ type: 'usage', depth: 1, node, usage: {} }, []],
    [{ type: 'node:enter', node }, []],
  ];

  it.each(cases)('%j is about %j', async (facts, topics) => {
    const { server, page } = await openedChat();
    expect(await changedBy(() => server.event('a', facts), page)).toEqual(topics);
  });

  it('is asked for again when the chat is read anew, because words may be missing in between', async () => {
    const { server, page } = await openedChat();
    const all = await changedBy(() => {
      server.breakStreams();
      server.event('a', { type: 'goal:update' });
      server.forgetWords();
      return settle(aWhile);
    }, page);
    expect(all).toContain('goal');
  });

  it('stays the same while another chat is worked on', async () => {
    const { server, page } = await openedChat();
    expect(await changedBy(() => server.event('b', { type: 'goal:update' }), page)).toEqual([]);
  });
});

describe('work beside the talk', () => {
  it.each([
    ['workflows', { type: 'workflow:update', runId: 'run', change: 'phase' }],
    ['teams', { type: 'team:update', teamId: 'team' }],
  ] as const)('%s are read again as soon as the server says that they moved', async (topic, facts) => {
    const { server, page } = await openedChat();
    const stop = page.store.followWork('a', topic);
    await settle();
    const read = page.network.count(topic);
    server.event('a', facts);
    await settle();
    expect(page.network.count(topic)).toBe(read + 1);
    stop();
  });

  it('is asked for once when a chat opens, however many parts of the page show it', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server);
    for (let part = 0; part < 3; part += 1) page.store.followWork('a', 'goal');
    page.store.openChat('a');
    await settle();
    page.store.followWork('a', 'goal');
    await settle();
    expect(page.content()).toBeUndefined();
    expect(page.content('a')).toBeDefined();
    expect(page.network.count('goal')).toBe(1);
    server.event('a', { type: 'goal:update' });
    await settle();
    expect(page.network.count('goal')).toBe(2);
  });
});

describe('the to-do list', () => {
  it('comes with the chat and is always the newest one', async () => {
    const { server, page } = await openedChat();
    server.event('a', { type: 'todo:update', todos: [todo('1', 'pending'), todo('2', 'pending')] });
    await settle();
    expect(page.content()?.todos?.map(({ status }) => status)).toEqual(['pending', 'pending']);
    server.event('a', { type: 'todo:update', todos: [todo('1', 'done'), todo('2', 'pending')] });
    server.event('a', { type: 'todo:update', depth: 1, todos: [todo('helper', 'pending')] });
    await settle();
    expect(page.content()?.todos?.map(({ status }) => status)).toEqual(['done', 'pending']);
    const other = await openWindow(server, { chat: 'a' });
    expect(other.content()?.todos).toEqual(page.content()?.todos);
  });
});

describe('a chat beside the opened one', () => {
  async function besideHelper() {
    const { server, page } = await openedChat();
    server.addChat({ id: 'helper', parentConversationId: 'a' });
    server.startRun('helper');
    server.addMessage('helper', { id: 'First', content: 'First' });
    const release = page.store.showBeside('helper');
    await settle();
    expect(page.texts('helper')).toEqual(['First']);
    return { server, page, release };
  }

  it('is kept right while it is shown, and the page goes on following the opened chat', async () => {
    const { server, page, release } = await besideHelper();
    server.addMessage('helper', { id: 'Second', content: 'Second' });
    server.callTool('helper', 'look');
    server.addMessage('a', { id: 'Here', content: 'Here' });
    await settle();
    expect(page.texts('a')).toEqual(['Here']);
    expect(page.texts('helper')).toEqual(['First', 'Second']);
    expect(page.network.lastRequests.at(-1)?.chat).toBe('a');

    release();
    const read = page.network.count('openChat');
    server.finishRun('helper');
    await settle();
    expect(page.network.count('openChat')).toBe(read);
  });

  it('is read once more when something happens while it is being read', async () => {
    const { server, page } = await besideHelper();
    page.network.held = [];
    server.callTool('helper', 'look');
    await settle();
    for (const goOn of page.network.held.splice(0)) goOn();
    await settle();
    server.finishRun('helper');
    await settle();
    page.network.release();
    await settle();
    expect(page.content('helper')?.run).toBeUndefined();
  });

  it.each([
    ['the connection is lost', (server: StandInServer) => server.breakStreams()],
    ['the server starts anew', (server: StandInServer) => server.restart()],
  ])('stays while the list is read again, and has what was missed, after %s', async (_, breaks) => {
    const { server, page } = await besideHelper();
    page.network.offline = true;
    breaks(server);
    server.addMessage('helper', { id: 'Second', content: 'Second' });
    server.finishRun('helper');
    server.callTool('helper', 'look');
    server.forgetWords();
    await settle();
    expect(page.texts('helper')).toEqual(['First']);
    page.network.offline = false;
    await settle(aWhile);
    expect(page.texts('helper')).toEqual(['First', 'Second']);
  });

  it('is not the one that is let go of when many other chats are opened', async () => {
    const { server, page } = await besideHelper();
    for (let index = 0; index < 60; index += 1) {
      server.addChat({ id: `other-${index}` });
      page.store.openChat(`other-${index}`);
      await settle();
    }
    expect(page.texts('helper')).toEqual(['First']);
  });
});

describe('a question of a part to the server', () => {
  const refusal = Object.assign(new Error('No such chat'), { status: 404 });

  it('is asked until there is an answer, and says meanwhile that there is trouble', async () => {
    const { page } = await openedChat();
    const request = jest.fn(async () => 'answer').mockRejectedValueOnce(new Error('No connection'));
    const troubles: unknown[] = [];
    const answer = page.store.ask(request, { onTrouble: trouble => troubles.push(trouble) });
    await settle(aWhile);
    expect(await answer).toBe('answer');
    expect(request).toHaveBeenCalledTimes(2);
    expect(troubles[0]).toEqual(new Error('No connection'));
  });

  it('is not asked again after a no, or when nobody waits for it any more', async () => {
    const { page } = await openedChat();
    const refused = jest.fn(async () => { throw refusal; });
    await expect(page.store.ask(refused)).rejects.toBe(refusal);
    expect(refused).toHaveBeenCalledTimes(1);

    const gone = new AbortController();
    const lost = jest.fn(async () => { throw new Error('No connection'); });
    const asked = page.store.ask(lost, { signal: gone.signal }).catch(() => 'given up');
    await settle(0);
    gone.abort();
    await settle(aWhile);
    expect(await asked).toBe('given up');
    expect(lost.mock.calls.length).toBeLessThanOrEqual(2);
  });
});
