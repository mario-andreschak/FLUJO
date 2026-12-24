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
    [{ type: 'resource:write', node, server: 'flujo', uri: 'flujo://run/a/1', source: 'snapshot' }, ['files']],
    [{ type: 'usage', node, usage: {} }, ['requests']],
    [{ type: 'model:dispatch', node }, ['requests']],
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
  it('is read again when somebody asks, and the page goes on following the opened chat', async () => {
    const { server, page } = await openedChat();
    server.addMessage('b', { id: 'First', content: 'First' });
    void page.store.readBeside('b');
    await settle();
    expect(page.texts('b')).toEqual(['First']);
    server.addMessage('b', { id: 'Second', content: 'Second' });
    server.addMessage('a', { id: 'Here', content: 'Here' });
    await settle();
    expect(page.texts('a')).toEqual(['Here']);
    expect(page.texts('b')).toEqual(['First']);
    void page.store.readBeside('b');
    await settle();
    expect(page.texts('b')).toEqual(['First', 'Second']);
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
