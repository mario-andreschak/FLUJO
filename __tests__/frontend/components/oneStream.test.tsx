/** However many windows of one browser show FLUJO, they share one lasting connection, and each hears what is for it. */
import type { ChatPageStreamRequest } from '@/shared/types/chatPage';
import type { HeardWord, Wish } from '@/frontend/services/oneStream';
import { installChangeStream, type ChangeStream } from '../../helpers/changeStream';
import { StandInChannel, standInLocks, windowsWithoutLocks } from '../../helpers/windowLocks';

const passTime = (ms: number) => jest.advanceTimersByTimeAsync(ms);
let stream: ReturnType<typeof installChangeStream>;
const only = (): ChangeStream => {
  expect(stream.open()).toHaveLength(1);
  return stream.open()[0];
};
const asked = () => new URL(only().url, 'http://localhost').searchParams;

/** Another window: its own copy of the page's code. */
function openWindow(first: Wish) {
  const heard: HeardWord[] = [];
  const window = {
    wish: first, heard, lost: 0, close: () => {}, channels: [] as StandInChannel[],
    words: () => heard.filter(({ type }) => type !== 'ping').map(word => word.type),
    hello: () => heard.findLast(word => word.type === 'hello')?.data,
  };
  const before = [...StandInChannel.open];
  jest.isolateModules(() => {
    const { listen } = require('@/frontend/services/oneStream') as typeof import('@/frontend/services/oneStream');
    window.close = listen({ wish: () => window.wish, hear: word => heard.push(word), lost: () => { window.lost += 1; } });
  });
  window.channels = StandInChannel.open.filter(channel => !before.includes(channel));
  return window;
}
const showing = (chat: string, from?: number, list = 1): Wish => ({ page: { chat, from, list, matters: 1 } satisfies ChatPageStreamRequest, changes: true });
const position = (chats: Record<string, number>, list = 1) => ({ list, matters: 1, chats });
const hello = (chats: Record<string, number>, list = 1) => ({ life: 'one', pingEvery: 2_000, now: Date.now(), from: position(chats, list) });

/** FLUJO answers whatever is opened, until nothing new is. */
async function answerAll() {
  const answered = new Set<ChangeStream>();
  for (let next; (next = stream.open().find(opened => !answered.has(opened)));) {
    answered.add(next);
    const query = new URL(next.url, 'http://localhost').searchParams;
    next.say('hello', hello(Object.fromEntries(query.getAll('chat').map((chat, at) => [chat, Number(query.getAll('from')[at])]))));
    await passTime(100);
  }
}

beforeEach(() => {
  jest.useFakeTimers();
  stream = installChangeStream();
});
afterEach(() => { jest.useRealTimers(); });

describe.each([['with locks of the browser', true], ['at an address without them', false]])('windows of one browser %s', (_, hasLocks) => {
  beforeEach(() => {
    windowsWithoutLocks();
    if (hasLocks) standInLocks();
  });

  it('eight that each show another chat have one connection, and each hears its own chat', async () => {
    const windows = Array.from({ length: 8 }, (_, at) => openWindow(showing(`chat-${at}`, at)));
    await passTime(2_000);
    await answerAll();
    expect(asked().getAll('chat').sort()).toEqual(windows.map((_, at) => `chat-${at}`));
    expect(asked().getAll('chat').map((chat, at) => `${chat} from ${asked().getAll('from')[at]}`)).toContain('chat-7 from 7');
    windows.forEach(({ hello }, at) => expect(hello()).toMatchObject({ from: { list: 1, matters: 1, chat: at } }));

    windows.forEach(({ heard }) => { heard.length = 0; });
    only().say('chat', { from: 3, event: { conversationId: 'chat-3', seq: 4 } });
    only().say('list', { from: 1, version: 2, rows: [], removed: [], total: 0 });
    only().changed('goals');
    await passTime(1_000);
    windows.forEach(({ words }, at) => expect(words()).toEqual(at === 3 ? ['chat', 'list', 'changed'] : ['list', 'changed']));
    windows.forEach(({ close }) => close());
    await passTime(1_000);
    expect(stream.open()).toHaveLength(0);
  });

  it('one that opens later is told from where its copies are, and the others go on where they were', async () => {
    const first = openWindow(showing('a', 5, 10));
    await passTime(2_000);
    only().say('hello', hello({ a: 5 }, 10));
    only().say('chat', { from: 5, event: { conversationId: 'a', seq: 9 } });
    only().say('list', { from: 10, version: 12, rows: [], removed: [], total: 0 });
    const old = only();
    const second = openWindow({ page: { chat: 'a', from: 7, list: 11 } });
    await passTime(1_000);
    expect(stream.open()).toHaveLength(2);
    const [, next] = stream.open();
    expect(next.url).toContain('list=11&matters=1&chat=a&from=7&changes=too');
    old.say('list', { from: 12, version: 13, rows: [], removed: [], total: 0 });
    next.say('hello', hello({ a: 7 }, 11));
    await passTime(1_000);
    expect(only()).toBe(next);
    expect(first.words()).toEqual(['hello', 'chat', 'list', 'list', 'hello']);
    expect(second.words()).toEqual(['hello']);
    expect([first.lost, second.lost]).toEqual([0, 0]);
    first.close();
    second.close();
  });

  it('go on with another one when the one with the connection closes, from where each is then', async () => {
    const holder = openWindow(showing('a', 1));
    await passTime(2_000);
    const left = openWindow(showing('b', 1));
    await passTime(100);
    await answerAll();
    left.wish = showing('b', 6, 4);
    holder.close();
    await passTime(6_000);
    expect(only().url).toContain('list=4&matters=1&chat=b&from=6&changes=too');
    expect(left.lost).toBe(0);
    left.close();
  });

  it('do not wait for one that sleeps with the connection', async () => {
    const holder = openWindow(showing('a', 1));
    await passTime(2_000);
    only().say('hello', hello({ a: 1 }));
    holder.channels.forEach(channel => { channel.asleep = true; });
    const next = openWindow(showing('b', 2));
    await passTime(10_000);
    const [, own] = stream.open();
    expect(own.url).toContain('chat=b&from=2');
    own.say('hello', hello({ b: 2 }));
    expect(next.hello()).toMatchObject({ from: { chat: 2 } });
    next.close();
    holder.close();
  });

  it('hear what changed also while the chats are closed, and whoever wants those asks again', async () => {
    const changes = openWindow({ changes: true });
    await passTime(2_000);
    only().say('hello', hello({}));
    const chats = openWindow({ page: { chat: 'a' } });
    await passTime(100);
    const [, both] = stream.open();
    expect(both.url).toContain('chat=a&from=&changes=too');
    both.say('hello', { ...hello({}), leftOut: ['page'] });
    both.changed('keys');
    await passTime(1_000);
    expect([changes.lost, chats.lost]).toEqual([0, 1]);
    expect(changes.words()).toEqual(['hello', 'hello', 'changed']);
    expect(only()).toBe(both);
    chats.close();
    changes.close();
  });

  it('mend a connection that breaks, and hear that it is lost when FLUJO is gone', async () => {
    const windows = [openWindow(showing('a', 1)), openWindow({ changes: true }), openWindow({ fleet: { after: 'e1' } })];
    await passTime(2_000);
    await answerAll();
    const first = only();
    first.say('fleet', { id: 'e2', at: '', kind: 'swarm', text: '' });
    await passTime(5_000);
    first.onerror?.();
    await passTime(100);
    expect(only()).not.toBe(first);
    expect(only().url).toContain('chat=a&from=1&changes=too&fleet=e2');
    expect(windows.map(({ lost }) => lost)).toEqual([0, 0, 0]);
    only().onerror?.();
    await passTime(100);
    expect(stream.open()).toHaveLength(0);
    expect(windows.map(({ lost }) => lost)).toEqual([1, 1, 1]);
    expect(windows.map(({ words }) => words().includes('fleet'))).toEqual([false, false, true]);
    windows.forEach(({ close }) => close());
  });
});
