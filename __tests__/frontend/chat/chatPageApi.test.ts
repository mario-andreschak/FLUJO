import { ChatPageApiError, createChatPageApi } from '@/frontend/chat/api';
import type { ChatPageWord } from '@/shared/types/chatPage';
import { standInSetup } from './standInServer';

const withoutWorkspace = (url: string) => url.replace(/[?&]workspace=default-workspace$/, '');
const calls: Array<[string, string, unknown]> = [];
let answer: () => Response = () => Response.json({});

class FakeEventSource {
  static last: FakeEventSource;
  onerror?: () => void;
  closed = false;
  private listeners = new Map<string, (event: { data: string }) => void>();
  constructor(readonly url: string) { FakeEventSource.last = this; }
  addEventListener(type: string, listener: (event: { data: string }) => void) { this.listeners.set(type, listener); }
  close() { this.closed = true; }
  say(type: string, data: string) { this.listeners.get(type)?.({ data }); }
}

const before = { fetch: globalThis.fetch, EventSource: globalThis.EventSource };
beforeEach(() => {
  calls.length = 0;
  answer = () => Response.json({});
  globalThis.fetch = (async (url: string, options: RequestInit) => {
    calls.push([options.method!, withoutWorkspace(url), options.body === undefined ? undefined : JSON.parse(String(options.body))]);
    return answer();
  }) as typeof fetch;
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
});
afterAll(() => Object.assign(globalThis, before));

describe('the requests of the chat page', () => {
  const api = createChatPageApi();
  const chat = '/v1/chat/conversations/a%2Fb';

  it.each([
    ['list', () => api.list({ q: 'one two', state: 'working', limit: 60, cursor: undefined }), 'GET', '/v1/chat/conversations/list?q=one+two&state=working&limit=60', undefined],
    ['openChat', () => api.openChat('a/b', { around: 'm', limit: 60 }), 'GET', `${chat}/open?around=m&limit=60`, undefined],
    ['messages', () => api.messages('a/b', { before: 'm' }), 'GET', `${chat}/messages?before=m`, undefined],
    ['sendMessage', () => api.sendMessage('a/b', { clientId: 'c', text: 'Hi', when: 'now' }), 'POST', `${chat}/messages`, { clientId: 'c', text: 'Hi', when: 'now' }],
    ['patchMessage', () => api.patchMessage('a/b', 'c', { when: 'now' }), 'PATCH', `${chat}/messages/c`, { when: 'now' }],
    ['deleteMessage', () => api.deleteMessage('a/b', 'c'), 'DELETE', `${chat}/messages/c`, undefined],
    ['stopChat', () => api.stopChat('a/b', { run: 'run-1', messages: ['c'] }), 'POST', `${chat}/stop`, { run: 'run-1', messages: ['c'] }],
    ['changeSetup', () => api.changeSetup('a/b', standInSetup), 'PATCH', `${chat}/setup`, standInSetup],
    ['renameChat', () => api.renameChat('a/b', 'New'), 'PATCH', chat, { title: 'New' }],
    ['markChats', () => api.markChats(['a', 'b'], { pinned: null }), 'PATCH', '/v1/chat/conversations/marks', { updates: [{ id: 'a', marks: { pinned: null } }, { id: 'b', marks: { pinned: null } }] }],
    ['deleteChats', () => api.deleteChats(['a']), 'POST', '/v1/chat/conversations/delete', { ids: ['a'] }],
    ['restoreChats', () => api.restoreChats(['a']), 'POST', '/v1/chat/conversations/restore', { ids: ['a'] }],
    ['needsYou', () => api.needsYou(), 'GET', '/api/needs-you', undefined],
    ['answerMatter', () => api.answerMatter('q/1', { action: 'approve' }), 'POST', '/api/needs-you/q%2F1', { action: 'approve' }],
    ['findInChat', () => api.findInChat('a/b', 'one two'), 'GET', `${chat}/search?q=one+two`, undefined],
    ['branchChat', () => api.branchChat('a/b', 'm', 'New', 'id'), 'POST', `${chat}/fork`, { messageId: 'm', half: 'head', title: 'New', id: 'id' }],
    ['leaveOut', () => api.leaveOut('a/b', 'm', true), 'PATCH', `${chat}/disabled-messages`, { messageIds: ['m'], disabled: true }],
    ['askAnotherAi', () => api.askAnotherAi('a/b', 'm'), 'POST', '/v1/meetings/consult', { conversationId: 'a/b', upToMessageId: 'm' }],
    ['stopSecondOpinion', () => api.stopSecondOpinion('o/1'), 'POST', '/v1/meetings/o%2F1/cancel', undefined],
  ] as const)('%s goes to its route', async (_name, ask, method, url, body) => {
    await ask();
    expect(calls).toEqual([[method, url, body]]);
  });

  it('stops a search that nobody needs any more', async () => {
    const fetched = jest.spyOn(globalThis, 'fetch');
    const { signal } = new AbortController();
    await api.findInChat('a', 'key', signal);
    expect(fetched.mock.calls.at(-1)![1]!.signal).toBe(signal);
  });

  it('unpacks the helpers', async () => {
    answer = () => Response.json({ id: 'a', children: [{ id: 'helper', children: [] }] });
    expect(await api.helpers('a')).toEqual([{ id: 'helper', children: [] }]);
  });

  it('counts only other AIs that read this chat and have not finished', async () => {
    const asked = (id: string, status: string, conversationId?: string) =>
      ({ id, status, participantNames: [id], ...(conversationId ? { origin: { conversationId } } : {}) });
    answer = () => Response.json([
      asked('works', 'running', 'a'), asked('done', 'completed', 'a'), asked('other chat', 'running', 'b'), asked('meeting', 'running'),
    ]);
    expect((await api.secondOpinions('a')).map(({ id }) => id)).toEqual(['works']);
  });

  it.each([
    [() => Response.json({ error: 'The disk is full.' }, { status: 507 }), 507, 'The disk is full.'],
    [() => Response.json({ message: 'Locked' }, { status: 423 }), 423, 'Locked'],
    [() => new Response('Bad gateway', { status: 502 }), 502, 'Bad gateway'],
    [() => new Response('', { status: 503 }), 503, 'HTTP 503'],
    [() => new Response('null', { status: 500 }), 500, 'HTTP 500'],
  ])('a no carries its number and what the server said', async (response, status, text) => {
    answer = response;
    const error: unknown = await api.needsYou().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ChatPageApiError);
    expect(error).toMatchObject({ status, message: text });
  });
});

describe('the stream of the chat page', () => {
  function listen() {
    const words: ChatPageWord[] = [];
    let lost = 0;
    const close = createChatPageApi().stream({ list: 3, matters: undefined, chat: 'a', from: 0 }, {
      onWord: word => words.push(word),
      onLost: () => { lost += 1; },
    });
    return { words, close, lost: () => lost, source: FakeEventSource.last };
  }

  it('asks from where the page is and hands on every kind of word', () => {
    const { words, source } = listen();
    expect(withoutWorkspace(source.url)).toBe('/v1/chat/stream?list=3&chat=a&from=0');
    const types = ['hello', 'ping', 'list', 'matters', 'chat', 'chat-reset', 'outbox', 'setup'];
    for (const type of types) source.say(type, '{}');
    expect(words.map(word => word.type)).toEqual(types);
  });

  it('is lost with every error, also one the browser would mend by itself, and with a word nobody can read', () => {
    const broken = listen();
    broken.source.onerror?.();
    expect([broken.lost(), broken.source.closed]).toEqual([1, true]);
    const garbled = listen();
    garbled.source.say('list', '{"version":');
    expect([garbled.lost(), garbled.source.closed, garbled.words]).toEqual([1, true, []]);
  });

  it('does not take a mistake of the page for a broken connection', () => {
    let lost = 0;
    createChatPageApi().stream({}, {
      onWord: () => { throw new Error('A mistake in the page'); },
      onLost: () => { lost += 1; },
    });
    expect(() => FakeEventSource.last.say('ping', '{}')).toThrow('A mistake in the page');
    expect(lost).toBe(0);
  });

  it('ends when it is closed', () => {
    const { close, source, lost } = listen();
    close();
    expect([source.closed, lost()]).toEqual([true, 0]);
  });
});
