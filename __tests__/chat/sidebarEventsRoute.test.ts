import type { NextRequest } from 'next/server';
import type { ExecutionEvent, RawExecutionEvent } from '@/shared/types/execution/events';

const assertLocalRequestMock = jest.fn((_request?: unknown, _options?: unknown): Response | null => null);
jest.mock('@/utils/http/localRequest', () => ({
  assertLocalRequest: (...args: [unknown, unknown?]) => assertLocalRequestMock(...args),
}));

jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: jest.fn(async () => undefined),
}));

const mockListChangesSince = jest.fn();
const mockListSnapshot = jest.fn();
const mockSubscribeList = jest.fn();
const mockListMarks = jest.fn();
jest.mock('@/backend/execution/flow/conversationIndex', () => ({
  conversationIndexChangesSince: (...args: unknown[]) => mockListChangesSince(...args),
  getConversationIndexSnapshot: (...args: unknown[]) => mockListSnapshot(...args),
  subscribeConversationIndex: (...args: unknown[]) => mockSubscribeList(...args),
  projectConversationIndexEvent: jest.fn(async () => undefined),
}));
jest.mock('@/backend/execution/flow/conversationMarks', () => ({
  loadConversationMarks: (...args: unknown[]) => mockListMarks(...args),
}));
jest.mock('@/backend/services/accounts/context', () => ({
  currentAccountPrincipal: () => ({ userId: 'person-one' }),
}));

import { GET } from '@/app/v1/chat/events/route';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { executionStreamAdmission } from '@/backend/execution/flow/engine/executionStream';

const readDataEvent = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<ExecutionEvent> => {
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + 2_000;

  while (Date.now() < deadline) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const chunk = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 100);
      }),
    ]);
    clearTimeout(timer);
    if (!chunk) continue;
    if (chunk.done) throw new Error('Sidebar event stream closed unexpectedly');
    buffer += decoder.decode(chunk.value, { stream: true });
    const match = buffer.match(/(?:^|\n)data: (.+)\n/);
    if (match) return JSON.parse(match[1]) as ExecutionEvent;
  }

  throw new Error('Timed out waiting for a sidebar lifecycle event');
};

describe('global sidebar lifecycle event stream', () => {
  beforeEach(() => {
    assertLocalRequestMock.mockReset().mockReturnValue(null);
    mockListChangesSince.mockReset().mockResolvedValue({ type: 'replay', version: 0, changes: [] });
    mockListSnapshot.mockReset().mockResolvedValue({ version: 0, summaries: [] });
    mockSubscribeList.mockReset().mockResolvedValue(() => undefined);
    mockListMarks.mockReset().mockResolvedValue({});
  });

  it('filters high-volume execution events before sending lifecycle changes', async () => {
    const abort = new AbortController();
    const request = {
      nextUrl: new URL('http://localhost/v1/chat/events?scope=sidebar'),
      headers: new Headers(),
      signal: abort.signal,
    } as unknown as NextRequest;
    const response = await GET(request);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const conversationId = 'sidebar-events-filter';

    try {
      executionEventBus.emit(conversationId, {
        type: 'model:delta',
        delta: 'token',
      } as RawExecutionEvent);
      executionEventBus.emit(conversationId, {
        type: 'run:done',
        status: 'completed',
      } as RawExecutionEvent);

      const event = await readDataEvent(reader);
      expect(event).toMatchObject({
        type: 'run:done',
        conversationId,
        status: 'completed',
      });
    } finally {
      abort.abort();
      await reader.cancel();
    }
  });

  it('rejects callers outside the selected exposure policy', async () => {
    assertLocalRequestMock.mockReturnValueOnce(new Response('forbidden', { status: 403 }));
    const request = {
      nextUrl: new URL('https://flujo.example.com/v1/chat/events?scope=sidebar'),
      headers: new Headers(),
      signal: new AbortController().signal,
    } as unknown as NextRequest;

    const response = await GET(request);

    expect(response.status).toBe(403);
    expect(assertLocalRequestMock).toHaveBeenCalledWith(request);
  });
});

describe('versioned conversation list stream', () => {
  beforeEach(() => {
    assertLocalRequestMock.mockReset().mockReturnValue(null);
    mockListChangesSince.mockReset();
    mockListSnapshot.mockReset().mockResolvedValue({ version: 0, summaries: [] });
    mockSubscribeList.mockReset().mockResolvedValue(() => undefined);
    mockListMarks.mockReset().mockResolvedValue({});
  });

  const request = (version: number) => ({
    nextUrl: new URL(`http://localhost/v1/chat/events?scope=list&version=${version}`),
    headers: new Headers(),
    signal: new AbortController().signal,
  }) as unknown as NextRequest;

  it('sends changed and removed rows with their versions and then streams live changes', async () => {
    mockListChangesSince.mockResolvedValueOnce({
      type: 'replay',
      version: 7,
      changes: [
        { type: 'list:changed', id: 'chat-one', version: 6 },
        { type: 'list:removed', id: 'chat-two', version: 7 },
      ],
    });
    mockListSnapshot.mockResolvedValue({
      version: 8,
      summaries: [{
        id: 'chat-one', title: 'One', flowId: 'flow', status: 'running',
        createdAt: 1, updatedAt: 2,
      }],
    });
    let listener!: (change: { type: 'list:changed'; id: string; version: number }) => void;
    mockSubscribeList.mockImplementationOnce(async callback => {
      listener = callback;
      return () => undefined;
    });
    const response = await GET(request(5));
    const reader = response.body!.getReader();
    try {
      const changed = await readDataEvent(reader) as unknown as { type: string; version: number; rows: unknown[] };
      const removed = await readDataEvent(reader) as unknown as { type: string; version: number; ids: string[] };
      expect(changed).toMatchObject({ type: 'list:changed', version: 6, rows: [{ id: 'chat-one' }] });
      expect(removed).toEqual({ type: 'list:removed', ids: ['chat-two'], version: 7 });
      listener({ type: 'list:changed', id: 'chat-one', version: 8 });
      const live = await readDataEvent(reader) as unknown as { type: string; version: number; rows: unknown[] };
      expect(live).toMatchObject({ type: 'list:changed', version: 8, rows: [{ id: 'chat-one' }] });
    } finally {
      await reader.cancel();
    }
  });

  it('finishes replay before sending changes that arrive during the handoff', async () => {
    let resolveReplay!: (value: unknown) => void;
    mockListChangesSince.mockImplementationOnce(() => new Promise(resolve => {
      resolveReplay = resolve;
    }));
    mockListSnapshot.mockResolvedValue({
      version: 8,
      summaries: [{
        id: 'chat-one', title: 'One', flowId: 'flow', status: 'running',
        createdAt: 1, updatedAt: 2,
      }],
    });
    let listener!: (change: { type: 'list:changed'; id: string; version: number }) => void;
    mockSubscribeList.mockImplementationOnce(async callback => {
      listener = callback;
      return () => undefined;
    });
    const response = await GET(request(5));
    const reader = response.body!.getReader();
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      listener({ type: 'list:changed', id: 'chat-one', version: 8 });
      await new Promise<void>(resolve => setImmediate(resolve));
      resolveReplay({
        type: 'replay',
        version: 7,
        changes: [
          { type: 'list:changed', id: 'chat-one', version: 6 },
          { type: 'list:removed', id: 'chat-two', version: 7 },
        ],
      });

      await expect(readDataEvent(reader)).resolves.toMatchObject({ version: 6 });
      await expect(readDataEvent(reader)).resolves.toMatchObject({ version: 7 });
      await expect(readDataEvent(reader)).resolves.toMatchObject({ version: 8 });
    } finally {
      await reader.cancel();
    }
  });

  it('sends a reset with the current version when replay has a gap', async () => {
    mockListChangesSince.mockResolvedValueOnce({ type: 'reset', version: 14 });
    const response = await GET(request(3));
    const reader = response.body!.getReader();
    try {
      expect(await readDataEvent(reader)).toEqual({ type: 'list:reset', version: 14 });
      expect(mockListSnapshot).not.toHaveBeenCalled();
    } finally {
      await reader.cancel();
    }
  });
});

describe('global execution stream recovery and compatibility', () => {
  const request = (query = '', lastEventId?: string) => ({
    nextUrl: new URL('http://localhost/v1/chat/events' + query),
    headers: new Headers(lastEventId === undefined ? {} : { 'last-event-id': lastEventId }),
    signal: new AbortController().signal,
  }) as unknown as NextRequest;

  it('keeps default IDs numeric and uses the browser cursor ahead of the original query', async () => {
    const firstSeq = executionEventBus.currentGlobalSeq();
    executionEventBus.emit('numeric-cursor', { type: 'run:start', flowId: 'f' });
    executionEventBus.emit('numeric-cursor', { type: 'run:done', status: 'completed' });
    const response = await GET(request('?fromSeq=' + firstSeq, String(firstSeq)));
    const reader = response.body!.getReader();
    try {
      await reader.read(); // connected comment
      const frame = new TextDecoder().decode((await reader.read()).value);
      expect(frame).toContain('id: ' + (firstSeq + 1) + '\n');
      expect(frame).toContain('"type":"run:done"');
      expect(frame).not.toContain('flujo-stream-control');
    } finally { await reader.cancel(); }
  });

  it('uses epoch-bound IDs only when the caller opts in', async () => {
    const window = executionEventBus.globalReplayWindow();
    executionEventBus.emit('epoch-cursor', { type: 'run:start', flowId: 'f' });
    const response = await GET(request('?cursorVersion=1&fromSeq=' + window.epoch + ':' + window.nextSeq));
    const reader = response.body!.getReader();
    try {
      await reader.read();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('id: ' + window.epoch + ':' + window.nextSeq);
    } finally { await reader.cancel(); }
  });

  it.each(['bad:0', 'old-epoch:0', '-1', '9007199254740992'])('recovers an invalid versioned cursor %s without replaying execution events', async cursor => {
    const response = await GET(request('?cursorVersion=1&fromSeq=' + cursor));
    const body = await response.text();
    expect(body).toContain('event: flujo-stream-control');
    expect(body).toContain('"reason":"cursor-reset"');
    expect(body).not.toContain('"type":"run:');
  });

  it('recovers a byte-evicted prefix without trying to replay a partial suffix', async () => {
    const fromSeq = executionEventBus.currentGlobalSeq();
    for (let index = 0; index < 8; index++) executionEventBus.emit('evicted-global', {
      type: 'model:delta', messageId: 'draft', delta: 'x'.repeat(700 * 1024),
    });
    const response = await GET(request('?fromSeq=' + fromSeq));
    const body = await response.text();
    expect(body).toContain('"reason":"replay-gap"');
    expect(body).not.toContain('"messageId":"draft"');
  });

  it('rejects admission before constructing a stream and preserves exposure checks', async () => {
    const releases: Array<() => void> = [];
    while (true) { const release = executionStreamAdmission.reserve(); if (!release) break; releases.push(release); }
    try {
      const response = await GET(request());
      expect(response.status).toBe(503);
      expect(response.headers.get('Retry-After')).toBe('3');
      assertLocalRequestMock.mockReturnValueOnce(new Response('forbidden', { status: 403 }));
      expect((await GET(request())).status).toBe(403);
    } finally { releases.forEach(release => release()); }
  });
});
