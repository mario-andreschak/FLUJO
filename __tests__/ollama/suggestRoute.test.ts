/**
 * @jest-environment node
 *
 * The suggest route is a stateless wrapper over suggestModel that takes the
 * hardware as query params (bytes or GB), so another app can get a suggestion for
 * its own machine. Covers param parsing, the GB convenience form, the graphics card,
 * and validation.
 */
import type { NextRequest } from 'next/server';
import { GET } from '@/app/api/local-models/suggest/route';

function getRequest(query: string): NextRequest {
  return new Request(
    `http://localhost:4200/api/local-models/suggest${query}`
  ) as unknown as NextRequest;
}

async function body(res: Response): Promise<any> {
  return JSON.parse(await res.text());
}

describe('GET /api/local-models/suggest', () => {
  it('suggests from ramGB', async () => {
    const res = await GET(getRequest('?ramGB=12'));
    expect(res.status).toBe(200);
    expect((await body(res)).suggestedModel).toBe('qwen3.5:2b');
  });

  it('accepts ramBytes and echoes the inputs', async () => {
    const res = await GET(getRequest(`?ramBytes=${24 * 1024 * 1024 * 1024}`));
    const b = await body(res);
    expect(b.suggestedModel).toBe('qwen3.5:9b');
    expect(b.totalRamBytes).toBe(24 * 1024 * 1024 * 1024);
    expect(b.vramBytes).toBeNull();
  });

  it('begins with the one that fits the graphics card', async () => {
    const res = await GET(getRequest('?ramGB=64&vramGB=12'));
    expect((await body(res)).suggestedModel).toBe('qwen3.5:4b');
  });

  it('says that nothing fits instead of naming one that forgets', async () => {
    expect((await body(await GET(getRequest('?ramGB=4')))).suggestedModel).toBeNull();
  });

  it('400s when no RAM param is given', async () => {
    const res = await GET(getRequest(''));
    expect(res.status).toBe(400);
  });

  it('400s on a non-numeric RAM param', async () => {
    const res = await GET(getRequest('?ramGB=lots'));
    expect(res.status).toBe(400);
  });
});
