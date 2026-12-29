import { createChatPageApi } from '@/frontend/chat/api';
import type { ChatPageWord } from '@/shared/types/chatPage';
import { standInSetup } from './standInServer';
import { RequestError } from '@/frontend/utils/request';

const withoutWorkspace = (url: string) => url.replace(/[?&]workspace=default-workspace$/, '');
const calls: Array<[string, string, unknown]> = [];
let answer: () => Response = () => Response.json({});

const { BroadcastChannel } = globalThis;
beforeAll(() => { Reflect.deleteProperty(globalThis, 'BroadcastChannel'); });
afterAll(() => { Object.assign(globalThis, { BroadcastChannel }); });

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

/** A server that has some of a file already, and says no when it is told to. */
class FakeUploadRequest {
  static received = 0;
  static status = 200;
  static beforeAnswer = () => {};
  upload: { onprogress?: (event: { loaded: number }) => void } = {};
  onload?: () => void;
  onabort?: () => void;
  onloadend?: () => void;
  status = 200;
  responseText = '';
  private url = '';
  open(_method: string, url: string) { this.url = withoutWorkspace(url); }
  setRequestHeader() {}
  abort() { this.onabort?.(); this.onloadend?.(); }
  send(body: Blob | null) {
    calls.push(['PUT', this.url, body?.size]);
    const offset = Number(new URL(this.url, 'http://flujo').searchParams.get('offset'));
    void Promise.resolve().then(() => {
      FakeUploadRequest.beforeAnswer();
      this.status = body && offset > FakeUploadRequest.received ? 409 : FakeUploadRequest.status;
      if (body && this.status === 200) {
        this.upload.onprogress?.({ loaded: body.size });
        FakeUploadRequest.received = Math.max(FakeUploadRequest.received, offset + body.size);
      }
      this.responseText = JSON.stringify(this.status === 507
        ? { error: 'The disk is full.' }
        : body ? { received: FakeUploadRequest.received } : { id: 'f', name: 'film.mov' });
      this.onload?.();
      this.onloadend?.();
    });
  }
}

const before = { fetch: globalThis.fetch, EventSource: globalThis.EventSource, XMLHttpRequest: globalThis.XMLHttpRequest };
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

  it('says that the person at this computer does it: only they bring somebody of another machine into a chat', async () => {
    const asked: RequestInit[] = [];
    globalThis.fetch = (async (_url: string, options: RequestInit) => { asked.push(options); return answer(); }) as typeof fetch;
    await api.sendMessage('a/b', { clientId: 'c', text: 'Hi', when: 'now', setup: standInSetup });
    await api.changeSetup('a/b', standInSetup);
    const mark = { 'content-type': 'application/json', 'x-flujo-owner-action': '1' };
    expect(asked.map(({ headers }) => Object.fromEntries(new Headers(headers)))).toEqual([mark, mark]);
  });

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
    ['markChats with legacy pins', () => api.markChats([], {}, ['old-1']), 'PATCH', '/v1/chat/conversations/marks', { updates: [], legacyPinnedIds: ['old-1'] }],
    ['deleteChats', () => api.deleteChats(['a']), 'POST', '/v1/chat/conversations/delete', { ids: ['a'] }],
    ['restoreChats', () => api.restoreChats(['a']), 'POST', '/v1/chat/conversations/restore', { ids: ['a'] }],
    ['needsYou', () => api.needsYou(), 'GET', '/api/needs-you', undefined],
    ['answerMatter', () => api.answerMatter('q/1', { action: 'approve' }), 'POST', '/api/needs-you/q%2F1', { action: 'approve' }],
    ['findInChat', () => api.findInChat('a/b', 'one two'), 'GET', `${chat}/search?q=one+two`, undefined],
    ['branchChat', () => api.branchChat('a/b', 'm', 'id'), 'POST', `${chat}/fork`, { messageId: 'm', half: 'head', id: 'id' }],
    ['correctMessage', () => api.correctMessage('a/b', 'm', 'id'), 'POST', `${chat}/fork`, { messageId: 'm', corrects: true, id: 'id' }],
    ['dropVersion', () => api.dropVersion('a/b'), 'DELETE', chat, undefined],
    ['leaveOut', () => api.leaveOut('a/b', 'm', true), 'PATCH', `${chat}/disabled-messages`, { messageIds: ['m'], disabled: true }],
    ['askAnotherAi', () => api.askAnotherAi('a/b', 'm', {}), 'POST', '/v1/meetings/consult', { conversationId: 'a/b', upToMessageId: 'm' }],
    ['askAnotherAi with choices', () => api.askAnotherAi('a/b', 'm', {
      answerers: [{ kind: 'memory', id: 'p', name: 'Pia' }, { kind: 'ai', id: 'g', name: 'Gemini' }], question: 'Why?',
    }), 'POST', '/v1/meetings/consult', {
      conversationId: 'a/b', upToMessageId: 'm', ask: 'Why?', participants: [{ name: 'Pia', personaId: 'p' }, { name: 'Gemini', modelId: 'g' }],
    }],
    ['actOnSecondOpinion', () => api.actOnSecondOpinion('o/1', 'stop'), 'POST', '/v1/meetings/o%2F1/cancel', undefined],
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

  it('lets changes go on when the page goes away, as far as browsers allow it', async () => {
    const fetched = jest.spyOn(globalThis, 'fetch');
    const letters = (count: number) => 'x'.repeat(count);
    await api.list({});
    await Promise.all([api.renameChat('a', letters(40_000)), api.renameChat('b', letters(40_000)), api.renameChat('c', 'New')]);
    await api.renameChat('d', letters(40_000));
    expect(fetched.mock.calls.map(([, options]) => options?.keepalive === true)).toEqual([false, true, false, true, true]);
  });

  it('unpacks the helpers', async () => {
    answer = () => Response.json({ id: 'a', children: [{ id: 'helper', children: [] }] });
    expect(await api.helpers('a')).toEqual([{ id: 'helper', children: [] }]);
  });

  it('tells how the other AIs that read this chat are getting on', async () => {
    const asked = (id: string, status: string, facts: object = {}) => ({
      id, status, mode: 'consult', participantNames: [id], activeParticipantCount: 1, updatedAt: 5, origin: { conversationId: 'a' }, ...facts,
    });
    answer = () => Response.json([
      asked('works', 'running'), asked('waits', 'draft'), asked('restarted', 'paused'), asked('said it', 'completed'),
      asked('all failed', 'completed', { activeParticipantCount: 0 }), asked('broke', 'error'),
      asked('stopped', 'cancelled'), asked('put away', 'completed', { origin: { conversationId: 'a', putAway: true } }),
      asked('other chat', 'running', { origin: { conversationId: 'b' } }), asked('meeting', 'running', { mode: 'meeting' }),
    ]);
    expect((await api.secondOpinions('a')).map(({ id, state, at }) => [id, state, at])).toEqual([
      ['works', 'asking', 5], ['waits', 'resting', 5], ['restarted', 'resting', 5], ['said it', 'answered', 5],
      ['all failed', 'failed', 5], ['broke', 'failed', 5],
    ]);
  });

  it.each([
    [() => Response.json({ error: 'The disk is full.' }, { status: 507 }), 507, 'The disk is full.'],
    [() => Response.json({ message: 'Locked' }, { status: 423 }), 423, 'Locked'],
    [() => new Response('Bad gateway', { status: 502 }), 502, 'HTTP 502'],
    [() => new Response('', { status: 503 }), 503, 'HTTP 503'],
    [() => new Response('null', { status: 500 }), 500, 'HTTP 500'],
  ])('a no carries its number and what the server said', async (response, status, text) => {
    answer = response;
    const error: unknown = await api.needsYou().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(RequestError);
    expect(error).toMatchObject({ status, words: text });
  });
});

describe('the stream of the chat page', () => {
  async function listen() {
    const words: ChatPageWord[] = [];
    let lost = 0;
    const close = createChatPageApi().stream(() => ({ list: 3, matters: undefined, chat: 'a', from: 0 }), {
      onWord: word => words.push(word),
      onLost: () => { lost += 1; },
    });
    await Promise.resolve();
    return { words, close, lost: () => lost, source: FakeEventSource.last };
  }

  it('asks from where the page is and hands on every kind of word about its own chat', async () => {
    const { words, source, close } = await listen();
    expect(withoutWorkspace(source.url)).toBe('/v1/chat/stream?list=3&chat=a&from=0');
    const types = ['hello', 'ping', 'list', 'matters', 'chat', 'chat-reset', 'outbox', 'setup'];
    for (const chat of ['b', 'a']) {
      for (const type of types) source.say(type, JSON.stringify({ chat, event: { conversationId: chat }, from: { list: 3, chats: { a: 7, b: 8 } } }));
    }
    expect(words.map(word => word.type)).toEqual(['hello', 'ping', 'list', 'matters', ...types]);
    expect(words[0]).toMatchObject({ data: { from: { list: 3, chat: 7 } } });
    close();
  });

  it('is lost with every error, also one the browser would mend by itself, and with a word nobody can read', async () => {
    const broken = await listen();
    broken.source.onerror?.();
    expect([broken.lost(), broken.source.closed]).toEqual([1, true]);
    broken.close();
    const garbled = await listen();
    garbled.source.say('list', '{"version":');
    expect([garbled.lost(), garbled.source.closed, garbled.words]).toEqual([1, true, []]);
    garbled.close();
  });

  it('does not take a mistake of the page for a broken connection', async () => {
    let lost = 0;
    const close = createChatPageApi().stream(() => ({}), {
      onWord: () => { throw new Error('A mistake in the page'); },
      onLost: () => { lost += 1; },
    });
    await Promise.resolve();
    expect(() => FakeEventSource.last.say('ping', JSON.stringify({ from: { chats: {} } }))).toThrow('A mistake in the page');
    expect(lost).toBe(0);
    close();
  });

  it('ends when it is closed', async () => {
    const { close, source, lost } = await listen();
    close();
    expect([source.closed, lost()]).toEqual([true, 0]);
  });
});

describe('a file on its way to the server', () => {
  const api = createChatPageApi();
  const MB = 1024 * 1024;
  const film = { id: 'f', name: 'film.mov', type: 'video/quicktime' };
  const parts = () => calls.map(([, url, size]) => [url, size]);
  const named = ['/api/chat/attachments/f?name=film.mov&type=video%2Fquicktime', undefined];

  beforeEach(() => {
    Object.assign(FakeUploadRequest, { received: 0, status: 200, beforeAnswer: () => {} });
    globalThis.XMLHttpRequest = FakeUploadRequest as unknown as typeof XMLHttpRequest;
  });

  it('goes in parts, says how far it is, and gets its name at the end', async () => {
    const shares: number[] = [];
    const file = await api.uploadFile(film, new Blob([new Uint8Array(40 * MB)]), {
      signal: new AbortController().signal, onProgress: share => shares.push(share),
    });
    expect(file).toEqual({ id: 'f', name: 'film.mov' });
    expect(parts()).toEqual([
      [`/api/uploads/f?offset=0&size=${40 * MB}`, 16 * MB],
      [`/api/uploads/f?offset=${16 * MB}&size=${40 * MB}`, 16 * MB],
      [`/api/uploads/f?offset=${32 * MB}&size=${40 * MB}`, 8 * MB],
      named,
    ]);
    expect(shares).toEqual([0.4, 0.8, 1]);
  });

  const offsets = () => parts().flatMap(([url]) => /offset=(\d+)/.exec(String(url))?.[1] ?? []).map(offset => Number(offset) / MB);

  it('goes on behind what the server has', async () => {
    FakeUploadRequest.received = 32 * MB;
    await api.uploadFile(film, new Blob([new Uint8Array(40 * MB)]), { signal: new AbortController().signal, onProgress: () => undefined });
    expect(offsets()).toEqual([0, 32]);
  });

  it('goes back to what the server has when that is less', async () => {
    let asked = 0;
    FakeUploadRequest.beforeAnswer = () => {
      asked += 1;
      if (asked === 2) FakeUploadRequest.received = 0;
    };
    await api.uploadFile(film, new Blob([new Uint8Array(40 * MB)]), { signal: new AbortController().signal, onProgress: () => undefined });
    expect(offsets()).toEqual([0, 16, 0, 16, 32]);
  });

  it('says why the server does not take it', async () => {
    FakeUploadRequest.status = 507;
    const upload = api.uploadFile(film, new Blob(['bytes']), { signal: new AbortController().signal, onProgress: () => undefined });
    await expect(upload).rejects.toMatchObject({ status: 507, words: 'The disk is full.' });
  });

  it('ends when it is taken back', async () => {
    const end = new AbortController();
    const upload = api.uploadFile(film, new Blob(['bytes']), { signal: end.signal, onProgress: () => end.abort(new Error('Taken back')) });
    await expect(upload).rejects.toThrow('Taken back');
    expect(parts()).toHaveLength(1);
  });

  it('may be empty', async () => {
    await api.uploadFile(film, new Blob([]), { signal: new AbortController().signal, onProgress: () => undefined });
    expect(parts()).toEqual([named]);
  });
});
