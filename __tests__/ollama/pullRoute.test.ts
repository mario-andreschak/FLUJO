/**
 * @jest-environment node
 *
 * Node env so the NDJSON streaming Response (a web ReadableStream) can be drained
 * with a reader. Ollama itself is a stand-in: what it says comes out as lines, as how much has
 * arrived, and as one result at the end.
 */
jest.mock('@/backend/execution/flow/retryAfter', () => ({
  ...jest.requireActual('@/backend/execution/flow/retryAfter'), waitForRetryWindow: jest.fn(async () => 'ready'),
}));
import { waitForRetryWindow } from '@/backend/execution/flow/retryAfter';
import type { NextRequest } from 'next/server';
import type { CommandStreamEvent } from '@/shared/types/streaming';

jest.mock('@/backend/services/ollama', () => ({
  pull: jest.fn(),
  // Keep formatting trivial and deterministic for the assertions below.
  formatPullProgress: (p: { status?: string }) => p.status ?? 'pulling',
}));

jest.mock('@/backend/services/ollama/connect', () => ({ connectLocalAi: jest.fn() }));

import { DELETE, POST } from '@/app/api/local-models/pull/route';
import * as ollama from '@/backend/services/ollama';
import { connectLocalAi } from '@/backend/services/ollama/connect';
import { loadedBefore, loadingNow } from '@/backend/services/ollama/loading';

function postRequest(body: unknown): NextRequest {
  return new Request('http://localhost:4200/api/local-models/pull', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  }) as unknown as NextRequest;
}

async function drain(res: Response): Promise<CommandStreamEvent[]> {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
  }
  return buf
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as CommandStreamEvent);
}

describe('POST /api/local-models/pull', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(connectLocalAi).mockResolvedValue({ id: 'local', name: 'local', ApiKey: '' });
  });

  it('streams progress as stdout then a success result', async () => {
    (ollama.pull as jest.Mock).mockImplementation(
      async (_model: string, onProgress: (p: unknown) => void) => {
        onProgress({ status: 'pulling manifest' });
        onProgress({ status: 'downloading', total: 100, completed: 100 });
        onProgress({ status: 'success' });
      }
    );

    const events = await drain(await POST(postRequest({ model: 'llama3.2:3b' })));

    expect(events[0]).toEqual({ type: 'status', phase: 'running', message: expect.any(String) });
    expect(events.filter((e) => e.type === 'stdout')).toHaveLength(3);
    expect(events.some((e) => e.type === 'progress')).toBe(false);
    expect(events[events.length - 1]).toEqual({
      type: 'result',
      success: true,
      commandOutput: 'Pulled llama3.2:3b',
    });
    expect(ollama.pull).toHaveBeenCalledWith('llama3.2:3b', expect.any(Function), expect.anything());
  });

  it('rejects an invalid model name with 400 and never calls pull', async () => {
    const res = await POST(postRequest({ model: 'bad name with spaces!' }));
    expect(res.status).toBe(400);
    expect(ollama.pull).not.toHaveBeenCalled();
  });

  it('surfaces an in-stream error as stderr and a failed result', async () => {
    (ollama.pull as jest.Mock).mockImplementation(
      async (_model: string, onProgress: (p: unknown) => void) => {
        onProgress({ error: 'pull model manifest: file does not exist' });
        onProgress({ status: 'success' });
      }
    );

    const events = await drain(await POST(postRequest({ model: 'nope' })));

    expect(events).toContainEqual({
      type: 'stderr',
      data: 'pull model manifest: file does not exist',
    });
    const last = events[events.length - 1];
    expect(last.type).toBe('result');
    expect((last as { success: boolean }).success).toBe(false);
    expect(last).toEqual({
      type: 'result', success: false, error: 'pull model manifest: file does not exist',
    });
    expect(events.filter((event) => event.type === 'result')).toHaveLength(1);
  });

  it('says how much of all parts together has arrived', async () => {
    (ollama.pull as jest.Mock).mockImplementation(async (_model: string, onProgress: (p: unknown) => void) => {
      onProgress({ status: 'pulling', digest: 'a', total: 100, completed: 40 });
      onProgress({ status: 'pulling', digest: 'a', total: 100, completed: 100 });
      onProgress({ status: 'pulling', digest: 'b', total: 20, completed: 5 });
      onProgress({ status: 'success' });
    });
    const events = await drain(await POST(postRequest({ model: 'qwen3.5:2b' })));
    expect(events.filter(({ type }) => type === 'progress')).toEqual([
      { type: 'progress', loadedBytes: 40, totalBytes: 100 },
      { type: 'progress', loadedBytes: 100, totalBytes: 100 },
      { type: 'progress', loadedBytes: 105, totalBytes: 120 },
      { type: 'progress', loadedBytes: 105, totalBytes: 120 },
    ]);
  });

  it('goes on after a broken connection as long as something arrives', async () => {
    const pull = (ollama.pull as jest.Mock)
      .mockImplementationOnce(async (_model: string, onProgress: (p: unknown) => void) => {
        onProgress({ digest: 'a', total: 100, completed: 60 });
        throw new Error('socket hang up');
      })
      .mockImplementationOnce(async (_model: string, onProgress: (p: unknown) => void) => {
        onProgress({ digest: 'a', total: 100, completed: 100 });
        onProgress({ status: 'success' });
      });
    const events = await drain(await POST(postRequest({ model: 'qwen3.5:2b' })));
    expect(events.at(-1)).toMatchObject({ type: 'result', success: true });
    expect(pull).toHaveBeenCalledTimes(2);
  });

  describe('when the connection breaks before anything arrives', () => {
    const waited = jest.mocked(waitForRetryWindow);
    beforeEach(() => waited.mockClear());
    const lastOf = async () => (await drain(await POST(postRequest({ model: 'qwen3.5:2b' })))).at(-1);

    it.each(['fetch failed', 'dial tcp: lookup registry.ollama.ai: no such host', 'read: connection reset by peer', 'unexpected EOF'])('tries again by itself: %s', async (reason) => {
      const pull = (ollama.pull as jest.Mock).mockReset()
        .mockRejectedValueOnce(new Error(reason))
        .mockImplementationOnce(async (_model: string, onProgress: (p: unknown) => void) => onProgress({ error: reason }))
        .mockImplementationOnce(async (_model: string, onProgress: (p: unknown) => void) => onProgress({ status: 'success' }));
      expect(await lastOf()).toMatchObject({ type: 'result', success: true });
      expect(pull).toHaveBeenCalledTimes(3);
      expect(waited).toHaveBeenCalledTimes(2);
    });

    it('says why when it stays broken', async () => {
      (ollama.pull as jest.Mock).mockReset().mockRejectedValue(new Error('no route to host'));
      expect(await lastOf()).toEqual({ type: 'result', success: false, error: 'no route to host' });
      expect(waited.mock.calls.length).toBeGreaterThan(1);
    });

    it('does not ask again for an AI that is not in the library', async () => {
      const pull = (ollama.pull as jest.Mock).mockReset().mockRejectedValue(new Error('pull model manifest: file does not exist'));
      expect(await lastOf()).toMatchObject({ success: false });
      expect(pull).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps loading when the page is closed, and the page finds it again', async () => {
    let finish = () => {};
    let say: (p: unknown) => void = () => {};
    const pull = (ollama.pull as jest.Mock).mockImplementation((_model: string, onProgress: (p: unknown) => void) => {
      say = onProgress;
      return new Promise<void>(resolve => { finish = resolve; });
    });
    const page = new AbortController();
    const first = await POST(new Request('http://localhost:4200/api/local-models/pull', {
      method: 'POST', body: JSON.stringify({ model: 'qwen3.5:2b' }), headers: { 'Content-Type': 'application/json' }, signal: page.signal,
    }) as unknown as NextRequest);
    page.abort();
    await drain(first);
    expect(pull.mock.calls[0][2].aborted).toBe(false);
    say({ digest: 'a', total: 100, completed: 70 });
    expect(loadingNow()).toEqual([{ model: 'qwen3.5:2b', loadedBytes: 70, totalBytes: 100 }]);

    const again = await POST(postRequest({ model: 'qwen3.5:2b' }));
    say({ digest: 'a', total: 100, completed: 100 });
    finish();
    expect((await drain(again)).at(-1)).toMatchObject({ type: 'result', success: true });
    expect(pull).toHaveBeenCalledTimes(1);
    expect(loadingNow()).toEqual([]);
  });

  it('stops when the person says so', async () => {
    (ollama.pull as jest.Mock).mockImplementation((_model: string, onProgress: (p: unknown) => void, signal: AbortSignal) => {
      onProgress({ digest: 'a', total: 100, completed: 10 });
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('stopped'))));
    });
    const loading = await POST(postRequest({ model: 'qwen3.5:2b' }));
    expect((await DELETE(postRequest({ model: 'qwen3.5:2b' }))).status).toBe(200);
    expect((await drain(loading)).at(-1)).toEqual({ type: 'result', success: false, error: 'stopped' });
    expect(loadingNow()).toEqual([]);
    expect(connectLocalAi).not.toHaveBeenCalled();
    expect(loadedBefore('qwen3.5:2b')).toBe(10);

    (ollama.pull as jest.Mock).mockRejectedValue(new Error('no route to host'));
    await drain(await POST(postRequest({ model: 'qwen3.5:2b' })));
    expect(loadedBefore('qwen3.5:2b')).toBe(10);
    (ollama.pull as jest.Mock).mockResolvedValue(undefined);
    await drain(await POST(postRequest({ model: 'qwen3.5:2b' })));
    expect(loadedBefore('qwen3.5:2b')).toBe(0);
  });
});
