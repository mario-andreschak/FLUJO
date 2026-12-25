/**
 * Regression test for the frontend chatService.
 *
 * The Chat component previously issued inline `axios` calls against the
 * RESTful /v1/chat/conversations endpoints. That surface was extracted into
 * `chatService` (mirroring the flow/mcp/model service pattern, fetch-based) so
 * the component no longer talks HTTP directly. These tests drive the service
 * against a mocked `fetch`, asserting the verb/URL/body for each endpoint, the
 * 204 (no content) path, and that non-2xx responses map to a ChatApiError that
 * carries the status and the server's `error` message.
 */
import { chatService, ChatApiError } from '@/frontend/services/chat';

// Minimal Response stub matching what the service reads (ok/status/text()).
function makeResponse(status: number, body?: unknown): Response {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  } as unknown as Response;
}

const fetchMock = jest.fn();

beforeEach(() => {
  fetchMock.mockReset();
  (global as any).fetch = fetchMock;
});

describe('chatService REST methods', () => {
  it('listConversationPage: sends the cursor paging contract', async () => {
    const page = {
      items: [{ id: 'a', title: 'A', flowId: null, createdAt: 1, updatedAt: 2 }],
      total: 3,
      hasMore: true,
      nextCursor: 'next page',
    };
    fetchMock.mockResolvedValueOnce(makeResponse(200, page));

    const result = await chatService.listConversationPage({
      limit: 25,
      cursor: 'previous page',
      search: 'needle',
      dimension: 'content',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/chat/conversations?paged=1&limit=25&cursor=previous+page&search=needle&dimension=content',
    );
    expect(result).toEqual(page);
  });

  it('searchChats: asks the search of the chats, with the chats of helpers on their own', async () => {
    const answer = { hits: [], indexed: 0.5 };
    fetchMock.mockResolvedValue(makeResponse(200, answer));
    const { signal } = new AbortController();
    expect(await chatService.searchChats({ q: 'two words', limit: 50, source: 'schedule', signal })).toEqual(answer);
    expect(fetchMock).toHaveBeenLastCalledWith('/v1/chat/conversations/search?q=two+words&view=all&helpers=own&limit=50&source=schedule', { signal });
  });

  it('listConversationPage: forwards an abort signal without serializing it into the URL', async () => {
    fetchMock.mockResolvedValueOnce(makeResponse(200, {
      items: [], total: 0, hasMore: false,
    }));
    const controller = new AbortController();

    await chatService.listConversationPage({
      limit: 50,
      search: 'needle',
      dimension: 'title',
      signal: controller.signal,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/chat/conversations?paged=1&limit=50&search=needle&dimension=title',
      { signal: controller.signal },
    );
  });

  it('listConversationPage: sends origin and descendant filters to the backend', async () => {
    fetchMock.mockResolvedValueOnce(makeResponse(200, {
      items: [], total: 0, hasMore: false,
    }));

    await chatService.listConversationPage({
      limit: 50,
      origin: 'subflow',
      descendantsOf: 'parent-1',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/chat/conversations?paged=1&limit=50&origin=subflow&descendantsOf=parent-1',
    );
  });

  it('listConversationPage: requests pinned families alongside the regular page', async () => {
    const page = { items: [{ id: 'recent' }], pinnedItems: [{ id: 'parent' }, { id: 'child' }], total: 3, hasMore: true };
    fetchMock.mockResolvedValueOnce(makeResponse(200, page));
    const result = await chatService.listConversationPage({ limit: 1, pinnedIds: ['parent', 'child'] });
    expect(fetchMock).toHaveBeenCalledWith('/v1/chat/conversations?paged=1&limit=1&pinnedId=parent&pinnedId=child');
    expect(result).toEqual(page);
  });

  it('getConversation: GET with encoded id', async () => {
    const conv = { id: 'x/y', title: 'T', messages: [], flowId: 'f', createdAt: 1, updatedAt: 2 };
    fetchMock.mockResolvedValueOnce(makeResponse(200, conv));

    const result = await chatService.getConversation('x/y');

    expect(fetchMock).toHaveBeenCalledWith('/v1/chat/conversations/x%2Fy?compactToolPayloads=1');
    expect(result).toEqual(conv);
  });

  it('getConversation: requests a bounded snapshot when messageLimit is set', async () => {
    const conv = { id: 'bounded', title: 'T', messages: [], flowId: 'f', createdAt: 1, updatedAt: 2 };
    fetchMock.mockResolvedValueOnce(makeResponse(200, conv));

    await chatService.getConversation('bounded', { messageLimit: 200 });

    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/chat/conversations/bounded?compactToolPayloads=1&messageLimit=200',
    );
  });

  it('getConversation: retries momentary 429/503 pressure before surfacing an error', async () => {
    jest.useFakeTimers();
    try {
      const conv = { id: 'busy', title: 'T', messages: [], flowId: 'f', createdAt: 1, updatedAt: 2 };
      fetchMock
        .mockResolvedValueOnce(makeResponse(429, { error: 'Conversation history reads are busy.' }))
        .mockResolvedValueOnce(makeResponse(503, { error: 'Insufficient memory.' }))
        .mockResolvedValueOnce(makeResponse(200, conv));
      const pending = chatService.getConversation('busy');
      await jest.advanceTimersByTimeAsync(5_000);
      await expect(pending).resolves.toEqual(conv);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally { jest.useRealTimers(); }
  });

  it('getConversation: maps a 404 to ChatApiError with status', async () => {
    fetchMock.mockResolvedValue(makeResponse(404, { error: 'Conversation not found' }));

    await expect(chatService.getConversation('missing')).rejects.toMatchObject({
      name: 'ChatApiError',
      status: 404,
      message: 'Conversation not found',
    });
    await expect(chatService.getConversation('missing2')).rejects.toBeInstanceOf(ChatApiError);
  });

  it('createConversation: POST with JSON body', async () => {
    const payload = { id: 'n', title: 'New', flowId: 'f', createdAt: 1, updatedAt: 1 };
    fetchMock.mockResolvedValueOnce(makeResponse(201, { ...payload }));

    await chatService.createConversation(payload);

    expect(fetchMock).toHaveBeenCalledWith('/v1/chat/conversations', expect.objectContaining({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }));
  });

  it('debugStep / debugContinue: POST to the debug routes', async () => {
    fetchMock.mockResolvedValueOnce(makeResponse(200, { status: 'paused_debug' }));
    await chatService.debugStep('c');
    expect(fetchMock).toHaveBeenLastCalledWith('/v1/chat/conversations/c/debug/step', { method: 'POST' });

    fetchMock.mockResolvedValueOnce(makeResponse(200, { status: 'completed' }));
    await chatService.debugContinue('c');
    expect(fetchMock).toHaveBeenLastCalledWith('/v1/chat/conversations/c/debug/continue', { method: 'POST' });

    fetchMock.mockResolvedValueOnce(makeResponse(200, { success: true }));
    await chatService.attachDebugger('c');
    expect(fetchMock).toHaveBeenLastCalledWith('/v1/chat/conversations/c/debug/attach', { method: 'POST' });

    fetchMock.mockResolvedValueOnce(makeResponse(200, { success: true, paused: true }));
    await expect(chatService.detachDebugger('c')).resolves.toEqual({ paused: true });
    expect(fetchMock).toHaveBeenLastCalledWith('/v1/chat/conversations/c/debug/attach', { method: 'DELETE' });
  });

  it('setBreakpoints: PUT with breakpoints array', async () => {
    fetchMock.mockResolvedValueOnce(makeResponse(200, { success: true, breakpoints: ['n1'] }));

    await chatService.setBreakpoints('c', ['n1']);

    expect(fetchMock).toHaveBeenCalledWith('/v1/chat/conversations/c/breakpoints', expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ breakpoints: ['n1'] }),
    }));
  });

  it('cancel: POST to the cancel route', async () => {
    fetchMock.mockResolvedValueOnce(makeResponse(200, {}));
    await chatService.cancel('c');
    expect(fetchMock).toHaveBeenCalledWith('/v1/chat/conversations/c/cancel', { method: 'POST' });
  });

  it('maps a 500 with an error body to ChatApiError carrying body + status', async () => {
    fetchMock.mockResolvedValueOnce(makeResponse(500, { error: 'boom' }));

    await chatService.cancel('c').then(
      () => { throw new Error('expected rejection'); },
      (err) => {
        expect(err).toBeInstanceOf(ChatApiError);
        expect(err.status).toBe(500);
        expect(err.message).toBe('boom');
        expect(err.body).toEqual({ error: 'boom' });
      }
    );
  });
});
