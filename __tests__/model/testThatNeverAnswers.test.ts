/** @jest-environment node */
/** A test of an AI whose address takes the question and never answers. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { waitUntil } from '../helpers/waitFor';
import { modelService } from '@/backend/services/model';
import { testModelConnection } from '@/backend/services/model/testConnection';
import type { Model } from '@/shared/types/model';
import { runWithWorkspace } from '@/utils/workspace';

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

const bothAsked = () => waitUntil(() => asked === 2);
const noAnswer = { ok: false, error: { code: 'ai-gives-no-answer', values: { minutes: 10 } } };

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
  expect(await result).toMatchObject({ ok: false, sdk: noAnswer, axios: noAnswer, tool: { skipped: true } });
  await left;
});

it('says it of an AI with stand-ins too', () => runWithWorkspace(`silent-with-stand-ins-${process.pid}`, async () => {
  const ai = (id: string): Model => ({ id, name: `vendor/${id}`, ApiKey: 'key', provider: 'openai', adapter: 'openai', baseUrl });
  for (const model of [ai('first'), ai('second'), { id: 'both', name: 'policy/both', ApiKey: '', fallbackPolicy: { modelIds: ['first', 'second'] } }]) {
    expect(await modelService.addModel(model)).toMatchObject({ success: true });
  }
  const time = new AbortController();
  jest.spyOn(AbortSignal, 'timeout').mockReturnValue(time.signal);
  const result = modelService.testModel({ modelId: 'both' });
  await waitUntil(() => asked === 1);
  time.abort();
  expect(await result).toMatchObject({ ok: false, adapter: noAnswer });
  await left;
  expect(asked).toBe(1);
}));
