import { INVALID_JSON_BODY_MESSAGE, readJsonBody, readJsonBodyOr } from '@/utils/http/jsonBody';

const sent = (body: string | undefined) => new Request('http://localhost/api/x', { method: 'POST', body });

describe('reading a route JSON body', () => {
  it.each([['{'], [''], ['{"name": "a",}'], ['not json']])('answers 400 with a plain message for %j', async raw => {
    const read = await readJsonBody(sent(raw));
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.response.status).toBe(400);
    expect(read.response.headers.get('cache-control')).toBe('no-store');
    await expect(read.response.json()).resolves.toEqual({ success: false, error: INVALID_JSON_BODY_MESSAGE });
  });

  it('gives a valid body as sent', async () => {
    await expect(readJsonBody(sent('{"name":"报告"}'))).resolves.toEqual({ ok: true, value: { name: '报告' } });
  });

  it('gives the fallback where a missing or broken body means "no body"', async () => {
    await expect(readJsonBodyOr(sent(undefined), null)).resolves.toBeNull();
    await expect(readJsonBodyOr(sent('{'), {})).resolves.toEqual({});
    await expect(readJsonBodyOr(sent('[1]'), null)).resolves.toEqual([1]);
  });
});
