/** @jest-environment node */
/** A test of an AI whose address takes the question and never answers. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { testModelConnection } from '@/backend/services/model/testConnection';

let server: http.Server;
let asked: number;
let left: Promise<void>;
let baseUrl: string;

beforeEach(async () => {
  asked = 0;
  let open = 0;
  left = new Promise(resolve => {
    server = http.createServer((_request, response) => {
      asked += 1;
      open += 1;
      response.on('close', () => { if (--open === 0) resolve(); });
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterEach(async () => {
  jest.restoreAllMocks();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
});

const bothAsked = async () => { while (asked < 2) await new Promise(resolve => setTimeout(resolve, 10)); };

it('ends on both ways when the person closes the test', async () => {
  const person = new AbortController();
  const result = testModelConnection({ modelName: 'silent', baseUrl, apiKey: 'key', signal: person.signal });
  await bothAsked();
  person.abort();
  await left;
  expect((await result).ok).toBe(false);
  expect(asked).toBe(2);
});

it('says that no answer came when nobody closes it', async () => {
  const time = new AbortController();
  jest.spyOn(AbortSignal, 'timeout').mockReturnValue(time.signal);
  const result = testModelConnection({ modelName: 'silent', baseUrl, apiKey: 'key' });
  await bothAsked();
  time.abort();
  const noAnswer = { ok: false, error: { code: 'ai-gives-no-answer', values: { minutes: 10 } } };
  expect(await result).toMatchObject({ ok: false, sdk: noAnswer, axios: noAnswer, tool: { skipped: true } });
  await left;
});
