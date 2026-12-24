import { uploadInParts } from '@/frontend/utils/uploadInParts';

const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

describe('sending a file to FLUJO in parts', () => {
  const realFetch = global.fetch;
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); global.fetch = realFetch; });

  it('waits for a FLUJO that is away and then goes on', async () => {
    let away = 40;
    const send = jest.fn(async () => { if (away-- > 0) throw new TypeError('Failed to fetch'); return answer(200, { received: 5 }); });
    global.fetch = send as typeof fetch;
    const done = uploadInParts(new Blob(['hello']));
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    await expect(done).resolves.toEqual(expect.any(String));
    expect(send).toHaveBeenCalledTimes(41);
  });

  it('leaves nothing behind when FLUJO keeps answering with an error', async () => {
    const calls: Array<[string, string | undefined]> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => { calls.push([url.split('?')[0], init?.method]); return answer(500, {}); }) as unknown as typeof fetch;
    const failed = expect(uploadInParts(new Blob(['hello']))).rejects.toThrow('500');
    await jest.advanceTimersByTimeAsync(60_000);
    await failed;
    expect(calls.map(([, method]) => method)).toEqual(['PUT', 'PUT', 'PUT', 'PUT', 'DELETE']);
    expect(new Set(calls.map(([url]) => url)).size).toBe(1);
  });
});
